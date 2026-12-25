import test from 'node:test';
import assert from 'node:assert/strict';
import type { BackgroundRequest } from '../src/shared/types';

const GEMINI_ORIGIN = 'https://gemini.google.com';
const PENDING_NEW_CHAT_STORAGE_KEY = 'gp_pending_new_chat_v1';

class DomNode {
  parentNode: DomElement | null = null;
  constructor(public readonly nodeType: number) {}
  get parentElement() { return this.parentNode; }
  get textContent() { return ''; }
  set textContent(_v: string) {}
}

class DomText extends DomNode {
  constructor(public data: string) { super(3); }
  override get textContent() { return this.data; }
  override set textContent(v: string) { this.data = v; }
}

class DomElement extends DomNode {
  readonly tagName: string;
  readonly childNodes: DomNode[] = [];
  readonly attributes: Record<string, string> = {};
  readonly style: Record<string, string> & { setProperty?: (k: string, v: string) => void } = {};
  ownerDocument: MockDocument | null = null;
  shadowRoot: DomShadowRoot | null = null;

  constructor(tagName: string, attributes: Record<string, string> = {}, text = '', ownerDocument: MockDocument | null = null) {
    super(1);
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    for (const [k, v] of Object.entries(attributes)) this.attributes[k] = v;
    this.style.setProperty = (k: string, v: string) => { this.style[k] = v; };
    if (text) this.appendChild(new DomText(text));
  }

  get children() { return this.childNodes.filter((n): n is DomElement => n instanceof DomElement); }
  get id() { return this.attributes.id ?? ''; }
  set id(v: string) { this.attributes.id = v; }
  get dataset(): Record<string, string | undefined> {
    return new Proxy(this.attributes, {
      get: (t, p: string) => t[`data-${p.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`],
      set: (t, p: string, v: string) => { t[`data-${p.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`] = String(v); return true; },
      deleteProperty: (t, p: string) => { delete t[`data-${p.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`]; return true; }
    });
  }
  get classList() {
    const getClasses = () => (this.attributes.class || '').split(/\s+/).filter(Boolean);
    return {
      [Symbol.iterator]: () => getClasses()[Symbol.iterator](),
      contains: (n: string) => getClasses().includes(n),
      add() {},
      remove() {},
      toggle() { return false; }
    };
  }
  getAttribute(n: string) { return Object.prototype.hasOwnProperty.call(this.attributes, n) ? this.attributes[n] : null; }
  setAttribute(n: string, v: string) { this.attributes[n] = String(v); }
  removeAttribute(n: string) { delete this.attributes[n]; }
  hasAttribute(n: string) { return Object.prototype.hasOwnProperty.call(this.attributes, n); }
  matches(s: string) { return s.split(',').some((p) => p.trim() === `#${this.id}` || p.trim().toLowerCase() === this.tagName.toLowerCase()); }
  closest(s: string): DomElement | null {
    let c: DomElement | null = this;
    while (c) { if (c.matches(s)) return c; c = c.parentElement; }
    return null;
  }
  querySelector(s: string) { return this.querySelectorAll(s)[0] ?? null; }
  querySelectorAll(s: string): DomElement[] {
    const out: DomElement[] = [];
    for (const c of this.children) { if (c.matches(s)) out.push(c); out.push(...c.querySelectorAll(s)); }
    return out;
  }
  appendChild<T extends DomNode>(c: T): T { c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild<T extends DomNode>(c: T): T {
    const i = this.childNodes.indexOf(c);
    if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; }
    return c;
  }
  remove() { this.parentNode?.removeChild(this); }
  addEventListener() {}
  removeEventListener() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}

class DomAnchor extends DomElement {
  constructor(attributes: Record<string, string> = {}, text = '', ownerDocument: MockDocument | null = null) {
    super('a', attributes, text, ownerDocument);
  }
  get href() { return new URL(this.getAttribute('href') || '', GEMINI_ORIGIN).href; }
}

class DomShadowRoot extends DomElement {
  constructor(public readonly host: DomElement, ownerDocument: MockDocument | null) {
    super('#shadow-root', {}, '', ownerDocument);
  }
}

class MockDocument {
  documentElement: DomElement;
  head: DomElement;
  body: DomElement;
  activeElement: DomElement | null = null;
  visibilityState = 'visible';

  constructor(public readonly defaultView: MockWindow) {
    this.documentElement = new DomElement('html', { lang: 'en' }, '', this);
    this.head = new DomElement('head', {}, '', this);
    this.body = new DomElement('body', {}, '', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) { return tag === 'a' ? new DomAnchor({}, '', this) : new DomElement(tag, {}, '', this); }
  getElementById(id: string) { return this.documentElement.querySelector(`#${id}`); }
  getElementsByTagName(tag: string) { return tag === '*' ? this.documentElement.querySelectorAll('*') : this.documentElement.querySelectorAll(tag); }
  querySelector(s: string) { return this.documentElement.querySelector(s); }
  querySelectorAll(s: string) { return this.documentElement.querySelectorAll(s); }
  addEventListener() {}
  removeEventListener() {}
}

class MockNavigation {
  readonly listeners = new Map<string, Array<(e: unknown) => void>>();
  addEventListener(type: string, fn: (e: unknown) => void) {
    const l = this.listeners.get(type) ?? [];
    l.push(fn);
    this.listeners.set(type, l);
  }
  emitCurrentEntryChange(navigationType = 'push') {
    for (const fn of this.listeners.get('currententrychange') ?? []) fn({ navigationType });
  }
}

class MockWindow {
  innerWidth = 1280;
  innerHeight = 900;
  readonly navigation = new MockNavigation();
  readonly sessionStore = new Map<string, string>();
  readonly sessionStorage = {
    getItem: (k: string) => this.sessionStore.get(k) ?? null,
    setItem: (k: string, v: string) => { this.sessionStore.set(k, String(v)); },
    removeItem: (k: string) => { this.sessionStore.delete(k); }
  };
  readonly location: { origin: string; href: string; pathname: string; assign: (url: string) => void };
  readonly timeouts = new Map<number, { fn: () => void; delay: number }>();
  private timerId = 1;

  constructor(initialHref: string) {
    const initial = new URL(initialHref);
    this.location = { origin: initial.origin, href: initial.href, pathname: initial.pathname, assign: () => {} };
  }
  navigateTo(url: string) {
    const next = new URL(url, this.location.href);
    this.location.href = next.href;
    this.location.pathname = next.pathname;
    this.navigation.emitCurrentEntryChange('push');
  }
  getComputedStyle(el: DomElement) { return { transitionDuration: '', ...el.style }; }
  matchMedia() { return { matches: true, addEventListener() {}, removeEventListener() {} }; }
  setTimeout(fn: () => void, delay = 0) { const id = this.timerId++; this.timeouts.set(id, { fn, delay }); return id; }
  clearTimeout(id: number) { this.timeouts.delete(id); }
  setInterval() { return this.timerId++; }
  clearInterval() {}
  requestAnimationFrame(fn: () => void) { return this.setTimeout(fn, 0); }
  cancelAnimationFrame(id: number) { this.clearTimeout(id); }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() { return true; }
  flushTimeouts(maxDelay = Number.POSITIVE_INFINITY) {
    const ready = Array.from(this.timeouts.entries()).filter(([, item]) => item.delay <= maxDelay);
    for (const [id] of ready) this.timeouts.delete(id);
    for (const [, { fn }] of ready) fn();
  }
}

test('cold-start gp_pending_new_chat_v1 restores during loadInitialState even if prompt is sent before slow sidebar mounts', async (t) => {
  const store = new Map<string, unknown>();
  const local = {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (keys == null) return Object.fromEntries(store.entries());
      if (typeof keys === 'string') return store.has(keys) ? { [keys]: store.get(keys) } : {};
      return {};
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
    },
    async remove(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    }
  };
  const sentMessages: BackgroundRequest[] = [];
  const win = new MockWindow(`${GEMINI_ORIGIN}/app`);
  win.sessionStorage.setItem(PENDING_NEW_CHAT_STORAGE_KEY, JSON.stringify({
    projectId: 'p1',
    userSlot: null,
    expiresAt: Date.now() + 20_000
  }));
  const doc = new MockDocument(win);
  let service!: ReturnType<Awaited<typeof import('../src/background/service')>['createBackgroundService']>;
  t.after(() => service?.dispose());

  for (const [k, v] of Object.entries({
    window: win,
    location: win.location,
    document: doc,
    navigator: { language: 'en', languages: ['en'] },
    getComputedStyle: (el: DomElement) => win.getComputedStyle(el),
    Document: MockDocument,
    ShadowRoot: DomShadowRoot,
    Node: DomNode,
    Element: DomElement,
    HTMLElement: DomElement,
    HTMLAnchorElement: DomAnchor,
    HTMLInputElement: DomElement,
    HTMLButtonElement: DomElement,
    HTMLTextAreaElement: class extends DomElement {},
    InputEvent: class {},
    MutationObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (v: string) => v },
    chrome: {
      runtime: {
        getManifest: () => ({ version: '3.2.0' }),
        sendMessage: async (req: BackgroundRequest) => {
          sentMessages.push(req);
          return service.handleMessage(req);
        }
      },
      storage: { local, onChanged: { addListener() {} } }
    }
  })) {
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
  }

  const { createBackgroundService } = await import('../src/background/service');
  service = createBackgroundService({ local });
  await service.handleMessage({
    type: 'upsertProject',
    project: { id: 'p1', name: 'Fast Folder', icon: 'default', iconStyle: 'duotone', isPinned: false, createdAt: 1, updatedAt: 1, sortIndex: 0 },
    editing: false
  });

  await import('../src/content/index');
  await new Promise((r) => setTimeout(r, 20));
  win.flushTimeouts(0);
  await new Promise((r) => setTimeout(r, 20));

  win.navigateTo(`${GEMINI_ORIGIN}/app/early-chat-1`);
  await new Promise((r) => setTimeout(r, 20));

  const moveMsg = sentMessages.find((m) => m.type === 'moveChat' && m.conversationId === 'early-chat-1');
  assert.ok(moveMsg, 'Pending target from gp_pending_new_chat_v1 must be restored before sidebar mounts');
  assert.equal(moveMsg.type === 'moveChat' && moveMsg.projectId, 'p1');
});
