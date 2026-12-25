import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { isNativeChatInProgress, isNativeChatUnread, isRelevantUnreadMutation } from '../src/content/dom/unread';
import {
  buildBlankNewChatUrl,
  findNativeNewChatTrigger,
  isNativeNewChatTriggerElement
} from '../src/content/dom/newChatTrigger';
import {
  clearPendingNewChatStorage,
  consumePendingNewChatStorage,
  isBlankNewChatUrl,
  PENDING_NEW_CHAT_STORAGE_KEY,
  PENDING_NEW_CHAT_TTL_MS,
  PendingNewChatStorageLike,
  savePendingNewChatStorage
} from '../src/content/pendingNewChat';
import { buildPanelMarkup, createProjectsPanel } from '../src/content/ui/projectsPanel';
import { createDefaultSyncStatus } from '../src/shared/sync';
import type { Project, RuntimeState } from '../src/shared/types';

const GEMINI_ORIGIN = 'https://gemini.google.com';
const PROJECTS_HOST_ID = 'gemini-projects-host';
const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'path', 'circle', 'rect', 'line', 'polygon', 'polyline']);

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#96;/g, '`')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function splitTopLevelSelectors(selectors: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuotes: string | null = null;
  let bracketDepth = 0;
  for (let i = 0; i < selectors.length; i += 1) {
    const ch = selectors[i];
    if (inQuotes) {
      current += ch;
      if (ch === inQuotes && selectors[i - 1] !== '\\') inQuotes = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuotes = ch;
      current += ch;
    } else if (ch === '[') {
      bracketDepth += 1;
      current += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      current += ch;
    } else if (ch === ',' && bracketDepth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function splitCombinators(selector: string): Array<{ combinator: ' ' | '>'; compound: string }> {
  const tokens: Array<{ combinator: ' ' | '>'; compound: string }> = [];
  let current = '';
  let pendingCombinator: ' ' | '>' = ' ';
  let inQuotes: string | null = null;
  let bracketDepth = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (inQuotes) {
      current += ch;
      if (ch === inQuotes && selector[i - 1] !== '\\') inQuotes = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuotes = ch;
      current += ch;
    } else if (ch === '[') {
      bracketDepth += 1;
      current += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      current += ch;
    } else if (bracketDepth === 0 && ch === '>') {
      if (current.trim()) {
        tokens.push({ combinator: pendingCombinator, compound: current.trim() });
        current = '';
      }
      pendingCombinator = '>';
    } else if (bracketDepth === 0 && /\s/.test(ch)) {
      if (current.trim()) {
        tokens.push({ combinator: pendingCombinator, compound: current.trim() });
        current = '';
        pendingCombinator = ' ';
      }
    } else {
      current += ch;
    }
  }
  if (current.trim()) tokens.push({ combinator: pendingCombinator, compound: current.trim() });
  return tokens;
}

function parseCompound(compound: string): {
  tag: string | null;
  id: string | null;
  classes: string[];
  attrs: Array<{ name: string; op?: '=' | '*='; value?: string }>;
  pseudoFocusVisible: boolean;
} {
  let rest = compound.replace(/:focus-visible/g, '');
  const pseudoFocusVisible = rest !== compound;
  let tag: string | null = null;
  const tagMatch = /^([\w*-]+)/.exec(rest);
  if (tagMatch) {
    tag = tagMatch[1];
    rest = rest.slice(tag.length);
  }
  let id: string | null = null;
  const classes: string[] = [];
  const attrs: Array<{ name: string; op?: '=' | '*='; value?: string }> = [];
  while (rest.length > 0) {
    if (rest[0] === '#') {
      const m = /^#([\w-]+)/.exec(rest);
      assert.ok(m, `Unsupported selector id in ${compound}`);
      id = m[1];
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '.') {
      const m = /^\.([\w-]+)/.exec(rest);
      assert.ok(m, `Unsupported selector class in ${compound}`);
      classes.push(m[1]);
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([\w-]+)(?:(\*?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
      assert.ok(m, `Unsupported selector attr in ${compound}`);
      attrs.push({
        name: m[1],
        op: m[2] as '=' | '*=' | undefined,
        value: m[3] ?? m[4] ?? m[5]
      });
      rest = rest.slice(m[0].length);
    } else {
      assert.fail(`Unsupported selector fragment "${rest}" in ${compound}`);
    }
  }
  return { tag, id, classes, attrs, pseudoFocusVisible };
}

class DomNode {
  readonly nodeType: number;
  parentNode: DomElement | null = null;
  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }
  get parentElement(): DomElement | null {
    return this.parentNode;
  }
  get textContent(): string {
    return '';
  }
  set textContent(_v: string) {
    // overridden in subclasses
  }
}

class DomText extends DomNode {
  constructor(public data: string) {
    super(3);
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(value: string) {
    this.data = value;
  }
}

class DomDocumentFragment extends DomNode {
  readonly childNodes: DomNode[] = [];
  constructor() {
    super(11);
  }
  get children(): DomElement[] {
    return this.childNodes.filter((n): n is DomElement => n instanceof DomElement);
  }
  get firstElementChild(): DomElement | null {
    return this.children[0] ?? null;
  }
  appendChild<T extends DomNode>(child: T): T {
    this.childNodes.push(child);
    return child;
  }
}

class DomElement extends DomNode {
  readonly tagName: string;
  readonly childNodes: DomNode[] = [];
  readonly attributes: Record<string, string> = {};
  readonly style: Record<string, string> & { setProperty?: (k: string, v: string) => void } = {};
  readonly listeners = new Map<string, Array<{ fn: (event: unknown) => void; capture: boolean }>>();
  ownerDocument: DomDocument | null = null;
  shadowRoot: DomShadowRoot | null = null;
  content: DomDocumentFragment | null = null;
  inert = false;
  checked = false;
  value = '';
  disabled = false;
  private rect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null;

  constructor(tagName: string, attributes: Record<string, string> = {}, text = '', ownerDocument: DomDocument | null = null) {
    super(1);
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    for (const [k, v] of Object.entries(attributes)) {
      this.attributes[k] = v;
      if (k === 'disabled') this.disabled = true;
    }
    if (this.tagName === 'TEMPLATE') {
      this.content = new DomDocumentFragment();
    }
    this.style.setProperty = (k: string, v: string) => {
      this.style[k] = v;
    };
    if (text) {
      this.appendChild(new DomText(text));
    }
  }

  get children(): DomElement[] {
    return this.childNodes.filter((node): node is DomElement => node instanceof DomElement);
  }

  get firstElementChild(): DomElement | null {
    return this.children[0] ?? null;
  }

  get previousElementSibling(): DomElement | null {
    const siblings = this.parentElement?.children;
    if (!siblings) return null;
    const idx = siblings.indexOf(this);
    return idx > 0 ? siblings[idx - 1] : null;
  }

  get nextElementSibling(): DomElement | null {
    const siblings = this.parentElement?.children;
    if (!siblings) return null;
    const idx = siblings.indexOf(this);
    return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
  }

  get id(): string {
    return this.attributes.id ?? '';
  }

  set id(value: string) {
    this.attributes.id = value;
  }

  get lang(): string {
    return this.attributes.lang ?? '';
  }

  get hidden(): boolean {
    return this.attributes.hidden !== undefined;
  }

  set hidden(val: boolean) {
    if (val) this.attributes.hidden = '';
    else delete this.attributes.hidden;
  }

  get title(): string {
    return this.attributes.title ?? '';
  }

  set title(val: string) {
    this.attributes.title = val;
  }

  get type(): string {
    return this.attributes.type ?? '';
  }

  set type(val: string) {
    this.attributes.type = val;
  }

  get className(): string {
    return this.attributes.class ?? '';
  }

  set className(val: string) {
    this.attributes.class = val;
  }

  get isConnected(): boolean {
    let cur: DomNode | null = this;
    while (cur) {
      if (this.ownerDocument && (cur === this.ownerDocument.documentElement || cur === this.ownerDocument.body)) {
        return true;
      }
      if (cur instanceof DomShadowRoot) return cur.host.isConnected;
      cur = cur.parentNode;
    }
    return false;
  }

  get dataset(): Record<string, string | undefined> {
    return new Proxy(this.attributes, {
      get: (target, prop: string) => {
        const attrName = `data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
        return target[attrName];
      },
      set: (target, prop: string, val: string) => {
        const attrName = `data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
        target[attrName] = String(val);
        return true;
      },
      deleteProperty: (target, prop: string) => {
        const attrName = `data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
        delete target[attrName];
        return true;
      }
    });
  }

  get classList() {
    const getClasses = () => (this.attributes.class || '').split(/\s+/).filter(Boolean);
    const setClasses = (list: string[]) => {
      if (list.length) this.attributes.class = list.join(' ');
      else delete this.attributes.class;
    };
    return {
      [Symbol.iterator]: () => getClasses()[Symbol.iterator](),
      contains: (name: string) => getClasses().includes(name),
      add: (...names: string[]) => {
        const list = getClasses();
        for (const name of names) if (!list.includes(name)) list.push(name);
        setClasses(list);
      },
      remove: (...names: string[]) => {
        setClasses(getClasses().filter((c) => !names.includes(c)));
      },
      toggle: (name: string, force?: boolean) => {
        const has = getClasses().includes(name);
        const next = force === undefined ? !has : force;
        if (next && !has) setClasses([...getClasses(), name]);
        else if (!next && has) setClasses(getClasses().filter((c) => c !== name));
        return next;
      }
    };
  }

  override get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join('');
  }

  override set textContent(value: string) {
    this.replaceChildren();
    if (value) this.appendChild(new DomText(value));
  }

  get innerHTML(): string {
    return this.childNodes.map((child) => {
      if (child instanceof DomText) return child.data;
      if (child instanceof DomElement) {
        const attrs = Object.entries(child.attributes).map(([k, v]) => ` ${k}="${v}"`).join('');
        return `<${child.tagName.toLowerCase()}${attrs}>${child.innerHTML}</${child.tagName.toLowerCase()}>`;
      }
      return '';
    }).join('');
  }

  set innerHTML(html: string) {
    const parsed = parseHtmlToNodes(html, this.ownerDocument);
    if (this.tagName === 'TEMPLATE' && this.content) {
      this.content.childNodes.length = 0;
      for (const node of parsed) this.content.appendChild(node);
    } else {
      this.replaceChildren(...parsed);
    }
  }

  insertAdjacentHTML(position: 'beforeend', html: string) {
    assert.equal(position, 'beforeend');
    for (const node of parseHtmlToNodes(html, this.ownerDocument)) {
      this.appendChild(node);
    }
  }

  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
    if (name === 'disabled') this.disabled = true;
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
    if (name === 'disabled') this.disabled = false;
  }

  hasAttribute(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.attributes, name);
  }

  toggleAttribute(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.hasAttribute(name) : force;
    if (next) this.setAttribute(name, '');
    else this.removeAttribute(name);
    return next;
  }

  getRootNode(): DomNode {
    let cur: DomNode = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur;
  }

  contains(node: DomNode | null): boolean {
    if (!node) return false;
    if (node === this) return true;
    return this.childNodes.some((child) => (child instanceof DomElement ? child.contains(node) : child === node));
  }

  private matchesCompound(compound: string): boolean {
    const parsed = parseCompound(compound);
    if (parsed.pseudoFocusVisible) return false;
    if (parsed.tag && parsed.tag !== '*' && this.tagName.toLowerCase() !== parsed.tag.toLowerCase()) return false;
    if (parsed.id && this.id !== parsed.id) return false;
    if (parsed.classes.length) {
      const classes = (this.attributes.class || '').split(/\s+/).filter(Boolean);
      if (!parsed.classes.every((c) => classes.includes(c))) return false;
    }
    for (const attr of parsed.attrs) {
      const actual = this.getAttribute(attr.name);
      if (actual === null) return false;
      if (attr.op === '=' && actual !== attr.value) return false;
      if (attr.op === '*=' && (!attr.value || !actual.includes(attr.value))) return false;
    }
    return true;
  }

  private matchesChain(tokens: Array<{ combinator: ' ' | '>'; compound: string }>, index: number): boolean {
    if (index < 0) return true;
    if (!this.matchesCompound(tokens[index].compound)) return false;
    if (index === 0) return true;
    const combinator = tokens[index].combinator;
    if (combinator === '>') {
      return Boolean(this.parentElement?.matchesChain(tokens, index - 1));
    }
    let ancestor = this.parentElement;
    while (ancestor) {
      if (ancestor.matchesChain(tokens, index - 1)) return true;
      ancestor = ancestor.parentElement;
    }
    return false;
  }

  matches(selectors: string): boolean {
    return splitTopLevelSelectors(selectors).some((sel) => {
      const tokens = splitCombinators(sel);
      return tokens.length > 0 && this.matchesChain(tokens, tokens.length - 1);
    });
  }

  closest(selectors: string): DomElement | null {
    let cur: DomElement | null = this;
    while (cur) {
      if (cur.matches(selectors)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelector(selector: string): DomElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): DomElement[] {
    const out: DomElement[] = [];
    for (const child of this.children) {
      if (child.matches(selector)) out.push(child);
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }

  appendChild<T extends DomNode>(child: T): T {
    return this.insertBefore(child, null);
  }

  insertBefore<T extends DomNode>(child: T, reference: DomNode | null): T {
    if (child === reference) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    const index = reference ? this.childNodes.indexOf(reference) : this.childNodes.length;
    assert.ok(index >= 0, 'Reference node must be a child');
    this.childNodes.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }

  removeChild<T extends DomNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChildren(...nodes: DomNode[]) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    for (const node of nodes) this.appendChild(node);
  }

  replaceWith(replacement: DomElement) {
    const parent = this.parentElement;
    if (!parent) return;
    parent.insertBefore(replacement, this);
    parent.removeChild(this);
  }

  remove() {
    this.parentNode?.removeChild(this);
  }

  addEventListener(type: string, fn: (event: unknown) => void, options?: boolean | { capture?: boolean; signal?: AbortSignal }) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const signal = typeof options === 'object' ? options?.signal : undefined;
    if (signal?.aborted) return;
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
    signal?.addEventListener('abort', () => {
      const next = (this.listeners.get(type) ?? []).filter((entry) => entry.fn !== fn || entry.capture !== capture);
      this.listeners.set(type, next);
    });
  }

  removeEventListener(type: string, fn: (event: unknown) => void, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(type, list.filter((entry) => entry.fn !== fn || entry.capture !== capture));
  }

  click() {
    const event = {
      type: 'click',
      target: this,
      currentTarget: this,
      button: 0,
      detail: 1,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      stopImmediatePropagation() {},
      composedPath: () => [this]
    };
    for (const entry of this.listeners.get('click') ?? []) entry.fn(event);
  }

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  animate() {
    return { finished: Promise.resolve(), cancel() {} };
  }

  get offsetWidth(): number {
    return this.rect?.width ?? 0;
  }

  setRect(rect: { left: number; top: number; width: number; height: number }) {
    this.rect = {
      ...rect,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height
    };
  }

  getBoundingClientRect() {
    return this.rect ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
}

class DomAnchor extends DomElement {
  constructor(attributes: Record<string, string> = {}, text = '', ownerDocument: DomDocument | null = null) {
    super('a', attributes, text, ownerDocument);
  }
  get href(): string {
    const raw = this.getAttribute('href');
    if (raw === null) return '';
    try {
      const origin = this.ownerDocument?.defaultView?.location?.origin ?? GEMINI_ORIGIN;
      return new URL(raw, origin).href;
    } catch {
      return raw;
    }
  }
}

class DomShadowRoot extends DomElement {
  readonly host: DomElement;
  activeElement: DomElement | null = null;
  constructor(host: DomElement, ownerDocument: DomDocument | null) {
    super('#shadow-root', {}, '', ownerDocument);
    this.host = host;
  }
  getElementById(id: string): DomElement | null {
    return this.querySelector(`#${id}`);
  }
  override getRootNode(): DomNode {
    return this;
  }
}

function parseHtmlToNodes(html: string, ownerDocument: DomDocument | null): DomNode[] {
  const root = new DomElement('div', {}, '', ownerDocument);
  const stack: DomElement[] = [root];
  const tokenRegex = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(html)) !== null) {
    const current = stack[stack.length - 1];
    if (match[1]) {
      const closeTag = match[1].toUpperCase();
      while (stack.length > 1) {
        const popped = stack.pop()!;
        if (popped.tagName === closeTag) break;
      }
    } else if (match[2]) {
      const tag = match[2].toLowerCase();
      const attrString = match[3] || '';
      const selfClosing = Boolean(match[4]) || VOID_TAGS.has(tag);
      const attrs: Record<string, string> = {};
      const attrRegex = /([a-zA-Z0-9:_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/=`]+)))?/g;
      let attrMatch: RegExpExecArray | null;
      while ((attrMatch = attrRegex.exec(attrString)) !== null) {
        attrs[attrMatch[1]] = decodeHtmlEntities(attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '');
      }
      const el = tag === 'a'
        ? new DomAnchor(attrs, '', ownerDocument)
        : new DomElement(tag, attrs, '', ownerDocument);
      current.appendChild(el);
      if (!selfClosing) stack.push(el);
    } else if (match[5]) {
      const text = decodeHtmlEntities(match[5]);
      if (text) current.appendChild(new DomText(text));
    }
  }
  return [...root.childNodes];
}

interface DomDocument {
  documentElement: DomElement;
  body: DomElement;
  activeElement: DomElement | null;
  defaultView: { location: { origin: string; href: string }; getComputedStyle: (el: DomElement) => Record<string, string> };
  createElement: (tag: string) => DomElement;
  getElementById: (id: string) => DomElement | null;
  querySelector: (selector: string) => DomElement | null;
  querySelectorAll: (selector: string) => DomElement[];
  addEventListener: (type: string, fn: (event: unknown) => void, options?: unknown) => void;
  removeEventListener: (type: string, fn: (event: unknown) => void, options?: unknown) => void;
}

const originalGlobals = new Map<string, PropertyDescriptor | undefined>();

function setGlobal(name: string, value: unknown) {
  if (!originalGlobals.has(name)) {
    originalGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

afterEach(() => {
  for (const [name, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  originalGlobals.clear();
});

function setupDomEnv(lang = 'en', href = `${GEMINI_ORIGIN}/app`) {
  const windowListeners = new Map<string, Array<(event: unknown) => void>>();
  const docListeners = new Map<string, Array<(event: unknown) => void>>();
  let timerId = 1;
  const scheduledTimeouts = new Map<number, { fn: () => void; delay: number }>();
  const scheduledRafs = new Map<number, () => void>();

  const defaultView = {
    location: { origin: GEMINI_ORIGIN, href },
    innerWidth: 1280,
    innerHeight: 900,
    getComputedStyle: (element: DomElement) => element.style,
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (fn: () => void, delay = 0) => {
      const id = timerId++;
      scheduledTimeouts.set(id, { fn, delay });
      return id;
    },
    clearTimeout: (id: number) => {
      scheduledTimeouts.delete(id);
    },
    requestAnimationFrame: (fn: () => void) => {
      const id = timerId++;
      scheduledRafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      scheduledRafs.delete(id);
    },
    addEventListener: (type: string, fn: (event: unknown) => void, options?: { signal?: AbortSignal }) => {
      if (options?.signal?.aborted) return;
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
      options?.signal?.addEventListener('abort', () => {
        windowListeners.set(type, (windowListeners.get(type) ?? []).filter((f) => f !== fn));
      });
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      windowListeners.set(type, (windowListeners.get(type) ?? []).filter((f) => f !== fn));
    }
  };

  const doc: DomDocument = {
    documentElement: null as unknown as DomElement,
    body: null as unknown as DomElement,
    activeElement: null,
    defaultView,
    createElement: (tag: string) => (tag === 'a' ? new DomAnchor({}, '', doc) : new DomElement(tag, {}, '', doc)),
    getElementById: (id: string) => doc.documentElement.querySelector(`#${id}`),
    querySelector: (selector: string) => doc.documentElement.querySelector(selector),
    querySelectorAll: (selector: string) => doc.documentElement.querySelectorAll(selector),
    addEventListener: (type: string, fn: (event: unknown) => void, options?: unknown) => {
      const signal = typeof options === 'object' && options !== null ? (options as { signal?: AbortSignal }).signal : undefined;
      if (signal?.aborted) return;
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
      signal?.addEventListener('abort', () => {
        docListeners.set(type, (docListeners.get(type) ?? []).filter((f) => f !== fn));
      });
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      docListeners.set(type, (docListeners.get(type) ?? []).filter((f) => f !== fn));
    }
  };

  const documentElement = new DomElement('html', { lang }, '', doc);
  const body = new DomElement('body', {}, '', doc);
  documentElement.appendChild(body);
  doc.documentElement = documentElement;
  doc.body = body;

  setGlobal('document', doc);
  setGlobal('window', defaultView);
  setGlobal('getComputedStyle', (el: DomElement) => ({ transitionDuration: '', ...el.style }));
  setGlobal('navigator', { language: lang, languages: [lang] });
  setGlobal('Document', class {});
  setGlobal('ShadowRoot', DomShadowRoot);
  setGlobal('Node', DomNode);
  setGlobal('Element', DomElement);
  setGlobal('HTMLElement', DomElement);
  setGlobal('HTMLAnchorElement', DomAnchor);
  setGlobal('HTMLInputElement', DomElement);
  setGlobal('HTMLButtonElement', DomElement);
  setGlobal('MutationObserver', class {
    observe() {}
    disconnect() {}
  });
  setGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '\\$&') });

  return {
    doc,
    body,
    window: defaultView,
    scheduledTimeouts,
    scheduledRafs,
    flushRafs() {
      const pending = Array.from(scheduledRafs.entries());
      scheduledRafs.clear();
      for (const [, fn] of pending) fn();
    },
    flushTimeouts() {
      const pending = Array.from(scheduledTimeouts.entries());
      scheduledTimeouts.clear();
      for (const [, { fn }] of pending) fn();
    }
  };
}

function addEl(parent: DomElement, tag: string, attributes: Record<string, string> = {}, text = ''): DomElement {
  const doc = parent.ownerDocument;
  const el = tag === 'a' ? new DomAnchor(attributes, text, doc) : new DomElement(tag, attributes, text, doc);
  return parent.appendChild(el);
}

// =============================================================================
// Unread Detection, Detached removedNodes, Negative Guards, Panel UI
// =============================================================================

test('detached removedNodes from remy-goal-status-badge and generic wrappers trigger isRelevantUnreadMutation and clear unread', () => {
  const { body } = setupDomEnv('en');
  const row = addEl(body, 'div', { 'data-test-id': 'conversation' });
  const link = addEl(row, 'a', { href: '/app/chat-1' });
  const badgeHost = addEl(link, 'remy-goal-status-badge');
  const unreadDot = addEl(badgeHost, 'span', { class: 'badge-icon unread' });

  assert.equal(isNativeChatUnread(row as unknown as Element, link as unknown as Element), true);

  // Detach unreadDot from badgeHost (simulating live DOM removal before MutationObserver callback fires)
  badgeHost.removeChild(unreadDot);
  assert.equal(unreadDot.parentElement, null);
  assert.equal(isRelevantUnreadMutation({
    type: 'childList',
    target: badgeHost as unknown as Node,
    addedNodes: [] as unknown as NodeList,
    removedNodes: [unreadDot] as unknown as NodeList
  } as unknown as MutationRecord), true);
  assert.equal(isNativeChatUnread(row as unknown as Element, link as unknown as Element), false);

  // Removing a detached <remy-goal-status-badge> containing .badge-icon.unread from a generic wrapper <div>
  const wrapper = addEl(link, 'div', { class: 'trailing' });
  const detachedBadgeHost = addEl(wrapper, 'remy-goal-status-badge');
  addEl(detachedBadgeHost, 'span', { class: 'badge-icon unread' });
  wrapper.removeChild(detachedBadgeHost);
  assert.equal(detachedBadgeHost.parentElement, null);
  assert.equal(isRelevantUnreadMutation({
    type: 'childList',
    target: wrapper as unknown as Node,
    addedNodes: [] as unknown as NodeList,
    removedNodes: [detachedBadgeHost] as unknown as NodeList
  } as unknown as MutationRecord), true);

  // Removing an in-progress badge from a generic wrapper triggers lifecycle tracking rescan
  const inProgress = addEl(wrapper, 'span', { class: 'badge-icon in-progress' });
  wrapper.removeChild(inProgress);
  assert.equal(isRelevantUnreadMutation({
    type: 'childList',
    target: wrapper as unknown as Node,
    addedNodes: [] as unknown as NodeList,
    removedNodes: [inProgress] as unknown as NodeList
  } as unknown as MutationRecord), true);

  // Removing a needs-input badge or unrelated ripple element from a generic wrapper does NOT trigger rescan
  const needsInput = addEl(wrapper, 'span', { class: 'badge-icon needs-input' });
  wrapper.removeChild(needsInput);
  assert.equal(isRelevantUnreadMutation({
    type: 'childList',
    target: wrapper as unknown as Node,
    addedNodes: [] as unknown as NodeList,
    removedNodes: [needsInput] as unknown as NodeList
  } as unknown as MutationRecord), false);

  const ripple = addEl(wrapper, 'span', { class: 'mat-ripple-element' });
  wrapper.removeChild(ripple);
  assert.equal(isRelevantUnreadMutation({
    type: 'childList',
    target: wrapper as unknown as Node,
    addedNodes: [] as unknown as NodeList,
    removedNodes: [ripple] as unknown as NodeList
  } as unknown as MutationRecord), false);
});

test('isNativeChatInProgress and isRelevantUnreadMutation cover streaming indicators and reject false positives', () => {
  const variants: Array<{ name: string; build: (row: DomElement, link: DomElement) => void }> = [
    {
      name: 'remy-goal-status-badge .badge-icon.in-progress',
      build: (_row, link) => {
        const host = addEl(link, 'remy-goal-status-badge');
        addEl(host, 'span', { class: 'badge-icon in-progress spinning' });
      }
    },
    {
      name: 'anchor .gem-nav-list-item.pending-animation',
      build: (_row, link) => {
        link.classList.add('gem-nav-list-item', 'pending-animation');
      }
    },
    {
      name: 'row .conversation.pending',
      build: (row) => {
        row.classList.add('conversation', 'pending');
      }
    },
    {
      name: 'row aria-busy=true',
      build: (row) => {
        row.setAttribute('aria-busy', 'true');
      }
    },
    {
      name: 'badge data-status=in-progress',
      build: (_row, link) => {
        addEl(link, 'span', { 'data-status': 'in-progress' });
      }
    },
    {
      name: 'badge data-status=generating',
      build: (_row, link) => {
        addEl(link, 'span', { 'data-status': 'generating' });
      }
    },
    {
      name: 'badge data-status=streaming',
      build: (_row, link) => {
        addEl(link, 'span', { 'data-status': 'streaming' });
      }
    },
    {
      name: 'remy-goal-status-badge [aria-label="In progress"]',
      build: (_row, link) => {
        const host = addEl(link, 'remy-goal-status-badge');
        addEl(host, 'span', { 'aria-label': 'In progress' });
      }
    },
    {
      name: 'trailing-content [aria-label="生成中"]',
      build: (row) => {
        const trailing = addEl(row, 'div', { class: 'trailing-content' });
        addEl(trailing, 'span', { 'aria-label': '生成中' });
      }
    }
  ];

  for (const variant of variants) {
    const { body } = setupDomEnv('zh-CN');
    const row = addEl(body, 'div', { 'data-test-id': 'conversation', 'data-gp-native-hidden': 'true' });
    row.style.display = 'none';
    const link = addEl(row, 'a', { href: '/app/c-stream' });
    variant.build(row, link);
    assert.equal(isNativeChatInProgress(row as unknown as Element, link as unknown as Element), true, variant.name);
    assert.equal(isNativeChatUnread(row as unknown as Element, link as unknown as Element), false, `${variant.name} must not be unread`);
  }

  // Negative cases
  {
    const { body } = setupDomEnv('zh-CN');
    const row = addEl(body, 'div', { 'data-test-id': 'conversation' });
    const link = addEl(row, 'a', { href: '/app/c-neg', 'aria-label': 'In progress' });
    const title = addEl(link, 'span', {
      class: 'title-text in-progress pending-animation',
      'aria-busy': 'true',
      'data-status': 'generating',
      'aria-label': '生成中'
    }, 'In progress 生成中');
    addEl(link, 'span', { tooltiptruncationtext: '' }, '正在生成');
    assert.equal(isNativeChatInProgress(row as unknown as Element, link as unknown as Element), false);
    assert.equal(isRelevantUnreadMutation({
      type: 'attributes',
      attributeName: 'aria-busy',
      target: title as unknown as Node,
      oldValue: null
    } as unknown as MutationRecord), false);
    assert.equal(isRelevantUnreadMutation({
      type: 'attributes',
      attributeName: 'class',
      target: title as unknown as Node,
      oldValue: 'title-text'
    } as unknown as MutationRecord), false);

    // .badge-icon.unread and .badge-icon.needs-input are not in-progress
    const badgeHost = addEl(link, 'remy-goal-status-badge');
    addEl(badgeHost, 'span', { class: 'badge-icon unread' });
    addEl(badgeHost, 'span', { class: 'badge-icon needs-input' });
    assert.equal(isNativeChatInProgress(row as unknown as Element, link as unknown as Element), false);

    // .hovered-trailing-content and #gemini-projects-host ignored
    const hover = addEl(row, 'div', { class: 'hovered-trailing-content' });
    addEl(hover, 'span', { class: 'badge-icon in-progress' });
    assert.equal(isNativeChatInProgress(row as unknown as Element, link as unknown as Element), false);

    const extHost = addEl(body, 'div', { id: PROJECTS_HOST_ID });
    const fakeRow = addEl(extHost, 'div', { 'aria-busy': 'true' });
    assert.equal(isNativeChatInProgress(fakeRow as unknown as Element, null), false);

    // Hidden ancestor suppresses in-progress
    const hiddenWrap = addEl(link, 'div');
    hiddenWrap.style.display = 'none';
    addEl(hiddenWrap, 'span', { class: 'badge-icon in-progress' });
    assert.equal(isNativeChatInProgress(row as unknown as Element, link as unknown as Element), false);
  }

  // Mutation relevance checks for class/attribute/container additions
  {
    const { body } = setupDomEnv('zh-CN');
    const row = addEl(body, 'div', { 'data-test-id': 'conversation' });
    const link = addEl(row, 'a', { href: '/app/c-mut', class: 'gem-nav-list-item' });
    const labelAndBadge = addEl(link, 'div', { class: 'label-and-badge' });
    const actionsContainer = addEl(row, 'div', { class: 'conversation-actions-container' });
    const trailingIcons = addEl(row, 'div', { class: 'trailing-icon-container' });
    const trailing = addEl(row, 'div', { class: 'trailing-content' });
    const statusLabel = addEl(trailing, 'span', { 'aria-label': '生成中' });
    const testIdNode = addEl(trailing, 'span', { 'data-test-id': 'in-progress-badge' });
    const ripple = addEl(row, 'div', { class: 'mat-ripple' });

    assert.equal(isRelevantUnreadMutation({
      type: 'attributes',
      attributeName: 'class',
      target: link as unknown as Node,
      oldValue: 'gem-nav-list-item pending-animation'
    } as unknown as MutationRecord), true);
    assert.equal(isRelevantUnreadMutation({
      type: 'attributes',
      attributeName: 'aria-label',
      target: statusLabel as unknown as Node,
      oldValue: ''
    } as unknown as MutationRecord), true);
    assert.equal(isRelevantUnreadMutation({
      type: 'attributes',
      attributeName: 'data-test-id',
      target: testIdNode as unknown as Node,
      oldValue: ''
    } as unknown as MutationRecord), true);
    for (const host of [labelAndBadge, actionsContainer, trailingIcons]) {
      assert.equal(isRelevantUnreadMutation({
        type: 'childList',
        target: host as unknown as Node,
        addedNodes: [addEl(body, 'span')] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList
      } as unknown as MutationRecord), true);
    }
    // Hover / ripple / focus churn stays ignored
    assert.equal(isRelevantUnreadMutation({
      type: 'attributes',
      attributeName: 'class',
      target: ripple as unknown as Node,
      oldValue: 'mat-ripple hover'
    } as unknown as MutationRecord), false);
    assert.equal(isRelevantUnreadMutation({
      type: 'attributes',
      attributeName: 'aria-label',
      target: link as unknown as Node,
      oldValue: 'In progress'
    } as unknown as MutationRecord), false);
  }
});

test('React Base UI and Angular unread badge variants, aria-hidden dots, and hidden ancestors on hidden folder rows', () => {
  const badgeVariants: Array<{ name: string; build: (row: DomElement, link: DomElement) => void }> = [
    {
      name: 'remy-goal-status-badge .badge-icon.unread with aria-hidden=true',
      build: (_row, link) => {
        const host = addEl(link, 'remy-goal-status-badge');
        addEl(host, 'span', { class: 'badge-icon unread', 'aria-hidden': 'true' });
      }
    },
    {
      name: 'direct .unread on row',
      build: (row) => {
        row.classList.add('unread');
      }
    },
    {
      name: '.unread-dot badge with aria-hidden=true',
      build: (_row, link) => {
        addEl(link, 'span', { class: 'unread-dot', 'aria-hidden': 'true' });
      }
    },
    {
      name: '[data-status="unread"] on badge',
      build: (_row, link) => {
        addEl(link, 'span', { 'data-status': 'unread', 'aria-hidden': 'true' });
      }
    },
    {
      name: '[data-unread="true"] on row',
      build: (row) => {
        row.setAttribute('data-unread', 'true');
      }
    },
    {
      name: '.soft-badge-dot with aria-hidden=true',
      build: (_row, link) => {
        addEl(link, 'span', { class: 'soft-badge-dot', 'aria-hidden': 'true' });
      }
    },
    {
      name: 'remy-goal-status-badge [aria-label="Unread"]',
      build: (_row, link) => {
        const host = addEl(link, 'remy-goal-status-badge');
        addEl(host, 'span', { 'aria-label': 'Unread' });
      }
    },
    {
      name: 'remy-goal-status-badge [aria-label="unread"]',
      build: (_row, link) => {
        const host = addEl(link, 'remy-goal-status-badge');
        addEl(host, 'span', { 'aria-label': 'unread' });
      }
    },
    {
      name: 'remy-goal-status-badge [aria-label="未读"]',
      build: (_row, link) => {
        const host = addEl(link, 'remy-goal-status-badge');
        addEl(host, 'span', { 'aria-label': '未读' });
      }
    },
    {
      name: '.trailing-content [aria-label="未读"]',
      build: (row) => {
        const trailing = addEl(row, 'div', { class: 'trailing-content' });
        addEl(trailing, 'span', { 'aria-label': '未读' });
      }
    }
  ];

  for (const variant of badgeVariants) {
    const { body } = setupDomEnv('en');
    const row = addEl(body, 'div', { 'data-test-id': 'conversation', 'data-gp-native-hidden': 'true' });
    row.style.display = 'none';
    const link = addEl(row, 'a', { href: '/app/chat-v' });
    variant.build(row, link);
    assert.equal(isNativeChatUnread(row as unknown as Element, link as unknown as Element), true, variant.name);
  }

  // Intermediate hidden ancestor between badge and row IS ignored even when row has data-gp-native-hidden="true"
  for (const hideFn of [
    (el: DomElement) => el.setAttribute('hidden', ''),
    (el: DomElement) => el.setAttribute('class', 'hidden'),
    (el: DomElement) => el.setAttribute('class', 'mat-badge-hidden'),
    (el: DomElement) => el.setAttribute('class', 'removed'),
    (el: DomElement) => { el.style.display = 'none'; },
    (el: DomElement) => { el.style.visibility = 'hidden'; }
  ]) {
    const { body } = setupDomEnv('en');
    const row = addEl(body, 'div', { 'data-test-id': 'conversation', 'data-gp-native-hidden': 'true' });
    row.style.display = 'none';
    const link = addEl(row, 'a', { href: '/app/chat-hidden' });
    const wrapper = addEl(link, 'div');
    hideFn(wrapper);
    addEl(wrapper, 'span', { class: 'badge-icon unread' });
    assert.equal(isNativeChatUnread(row as unknown as Element, link as unknown as Element), false);
  }

  // Scoped aria-label mutation triggers rescan inside remy-goal-status-badge/.trailing-content, not on <a> or .title-text
  {
    const { body } = setupDomEnv('en');
    const row = addEl(body, 'div', { 'data-test-id': 'conversation' });
    const link = addEl(row, 'a', { href: '/app/chat-m' });
    const title = addEl(link, 'span', { class: 'title-text', 'aria-label': 'Unread' }, 'Unread');
    const trailing = addEl(row, 'div', { class: 'trailing-content' });
    const badge = addEl(trailing, 'span', { 'aria-label': '未读' });

    assert.equal(isRelevantUnreadMutation({
      type: 'attributes',
      attributeName: 'aria-label',
      target: badge as unknown as Node,
      oldValue: ''
    } as unknown as MutationRecord), true);
    assert.equal(isRelevantUnreadMutation({
      type: 'attributes',
      attributeName: 'aria-label',
      target: title as unknown as Node,
      oldValue: ''
    } as unknown as MutationRecord), false);
    assert.equal(isRelevantUnreadMutation({
      type: 'attributes',
      attributeName: 'aria-label',
      target: link as unknown as Node,
      oldValue: ''
    } as unknown as MutationRecord), false);
  }
});

test('negative guards reject unread-named titles, in-progress/needs-input badges, extension host, hover churn, and cross-row pollution', () => {
  const { body } = setupDomEnv('en');

  // Titles containing "Unread" / "未读" with tricky attributes never false-positive
  const rowTitle = addEl(body, 'div', { 'data-test-id': 'conversation' });
  const linkTitle = addEl(rowTitle, 'a', { href: '/app/c-title', 'aria-label': 'Unread' });
  const titleSpan = addEl(linkTitle, 'span', {
    class: 'title-text unread',
    'data-unread': 'true',
    'data-status': 'unread',
    'aria-label': 'Unread'
  }, 'Unread');
  addEl(linkTitle, 'span', { tooltiptruncationtext: '' }, '未读');
  assert.equal(isNativeChatUnread(rowTitle as unknown as Element, linkTitle as unknown as Element), false);
  assert.equal(isRelevantUnreadMutation({
    type: 'attributes',
    attributeName: 'data-unread',
    target: titleSpan as unknown as Node,
    oldValue: null
  } as unknown as MutationRecord), false);

  // .badge-icon.in-progress & .badge-icon.needs-input
  const rowProgress = addEl(body, 'div', { 'data-test-id': 'conversation' });
  const linkProgress = addEl(rowProgress, 'a', { href: '/app/c-prog' });
  const hostProg = addEl(linkProgress, 'remy-goal-status-badge');
  addEl(hostProg, 'span', { class: 'badge-icon in-progress' });
  addEl(hostProg, 'span', { class: 'badge-icon needs-input' });
  assert.equal(isNativeChatUnread(rowProgress as unknown as Element, linkProgress as unknown as Element), false);

  // #gemini-projects-host & .hovered-trailing-content never false-positive
  const projectsHost = addEl(body, 'div', { id: PROJECTS_HOST_ID });
  const fakeRow = addEl(projectsHost, 'div', { class: 'gp-chat-row' });
  const fakeBadge = addEl(fakeRow, 'span', { class: 'badge-icon unread' });
  assert.equal(isNativeChatUnread(fakeRow as unknown as Element, null), false);
  assert.equal(isRelevantUnreadMutation({
    type: 'childList',
    target: fakeRow as unknown as Node,
    addedNodes: [fakeBadge] as unknown as NodeList,
    removedNodes: [] as unknown as NodeList
  } as unknown as MutationRecord), false);

  const hoverContainer = addEl(rowTitle, 'div', { class: 'hovered-trailing-content' });
  const hoverBadge = addEl(hoverContainer, 'span', { class: 'badge-icon unread' });
  assert.equal(isNativeChatUnread(rowTitle as unknown as Element, linkTitle as unknown as Element), false);
  assert.equal(isRelevantUnreadMutation({
    type: 'attributes',
    attributeName: 'class',
    target: hoverBadge as unknown as Node,
    oldValue: ''
  } as unknown as MutationRecord), false);

  // Multi-link parent container: scanning link1 scoped to link1 does not pollute from sibling link2's badge
  const sharedParent = addEl(body, 'div', { class: 'shared-group' });
  const link1 = addEl(sharedParent, 'a', { href: '/app/c-clean' }, 'Clean chat');
  const link2 = addEl(sharedParent, 'a', { href: '/app/c-unread' }, 'Unread chat');
  addEl(link2, 'span', { class: 'badge-icon unread' });
  assert.equal(isNativeChatUnread(link1 as unknown as Element, link1 as unknown as Element), false);
  assert.equal(isNativeChatUnread(link2 as unknown as Element, link2 as unknown as Element), true);
});

test('3-level panel unread UI renders and updateActiveChat clears unread on chat row, folder, and collapsed header', () => {
  const { doc, body } = setupDomEnv('en');
  const host = addEl(body, 'div', { id: PROJECTS_HOST_ID });
  const shadow = new DomShadowRoot(host, doc);
  host.shadowRoot = shadow;
  const overlayHost = addEl(body, 'div', { id: 'gemini-projects-overlay' });
  const overlayShadow = new DomShadowRoot(overlayHost, doc);
  overlayHost.shadowRoot = overlayShadow;

  const projects: Project[] = [
    { id: 'p-open', name: 'Open Folder', icon: 'default', iconStyle: 'duotone', isPinned: false, createdAt: 1, updatedAt: 1, sortIndex: 0 },
    { id: 'p-closed', name: 'Closed Folder', icon: 'default', iconStyle: 'duotone', isPinned: false, createdAt: 2, updatedAt: 2, sortIndex: 1 }
  ];
  const state: RuntimeState = {
    projects,
    chatIndex: new Map([
      ['c-open-unread', { conversationId: 'c-open-unread', title: 'Unread Chat', projectId: 'p-open', updatedAt: 10 }],
      ['c-closed-unread', { conversationId: 'c-closed-unread', title: 'Hidden Unread', projectId: 'p-closed', updatedAt: 9 }]
    ]),
    expandedProjectIds: new Set(['p-open']),
    nativeConversationIds: new Set(['c-open-unread', 'c-closed-unread']),
    unreadConversationIds: new Set(['c-open-unread', 'c-closed-unread']),
    nativeChatsReady: true,
    activeConversationId: null,
    ui: { createModalOpen: false, contextMenuOpen: false, pendingMoveConversationId: null },
    uiPrefs: { projectsCollapsed: true }
  };

  const panel = createProjectsPanel({
    shadow: shadow as unknown as ShadowRoot,
    overlayShadow: overlayShadow as unknown as ShadowRoot,
    getSyncStatus: () => createDefaultSyncStatus(),
    onSyncNow: async () => createDefaultSyncStatus(),
    onConnectGoogleDrive: async () => createDefaultSyncStatus(),
    onDisconnectGoogleDrive: async () => createDefaultSyncStatus(),
    onSaveProject: async () => {},
    onToggleProjectPin: async () => {},
    onToggleProjectExpand: () => {},
    onDeleteProject: () => {},
    onToggleCollapse: () => {},
    onToggleIconMotion: () => {},
    getResponseFoldingEnabled: () => true,
    onToggleResponseFolding: () => {},
    onRemoveChatFromProject: async () => {},
    onMoveChatToProject: async () => {},
    onUndoMoveChat: async () => {},
    canRunNativeChatAction: () => false,
    onNativeChatAction: async () => false
  });

  try {
    panel.render(state);

    // Level 1: Collapsed Projects header shows .gp-section-unread + has-unread
    const titleEl = shadow.querySelector('[data-gp-action="toggle-section"]')!;
    assert.equal(titleEl.classList.contains('collapsed'), true);
    assert.equal(titleEl.classList.contains('has-unread'), true);
    assert.equal(titleEl.getAttribute('data-gp-unread'), 'true');
    assert.ok(titleEl.querySelector('.gp-section-unread'));

    // Level 2: Collapsed folder row shows unread markers (has-unread + data-gp-unread="true")
    const closedRow = shadow.querySelector('[data-gp-project-id="p-closed"] .gp-project-row')!;
    assert.equal(closedRow.classList.contains('has-unread'), true);
    assert.equal(closedRow.getAttribute('data-gp-unread'), 'true');

    // Level 3: Expanded folder chat item shows .gp-chat-unread
    const openChatRow = shadow.querySelector('[data-gp-chat-id="c-open-unread"]')!;
    assert.equal(openChatRow.classList.contains('unread'), true);
    assert.equal(openChatRow.getAttribute('data-gp-unread'), 'true');
    assert.ok(openChatRow.querySelector('.gp-chat-unread'));

    // Opening c-open-unread clears unread on chat row and parent folder
    state.activeConversationId = 'c-open-unread';
    panel.render(state);

    const activeChatRow = shadow.querySelector('[data-gp-chat-id="c-open-unread"]')!;
    assert.equal(activeChatRow.classList.contains('active'), true);
    assert.equal(activeChatRow.classList.contains('unread'), false);
    assert.equal(activeChatRow.getAttribute('data-gp-unread'), null);
    assert.equal(activeChatRow.querySelector('.gp-chat-unread'), null);
    assert.equal(activeChatRow.querySelector('.gp-chat-link')?.getAttribute('aria-label'), null);

    // Removing from unreadConversationIds also keeps everything cleared on re-render
    state.unreadConversationIds.delete('c-open-unread');
    panel.render(state);
    const updatedChatRow = shadow.querySelector('[data-gp-chat-id="c-open-unread"]')!;
    assert.equal(updatedChatRow.classList.contains('unread'), false);
    assert.equal(updatedChatRow.querySelector('.gp-chat-unread'), null);

    const openProjectRow = shadow.querySelector('[data-gp-project-id="p-open"] .gp-project-row')!;
    assert.equal(openProjectRow.classList.contains('has-unread'), false);
    assert.equal(openProjectRow.getAttribute('data-gp-unread'), null);

    // Closed folder and collapsed section header remain unread until c-closed-unread is read
    assert.equal(closedRow.classList.contains('has-unread'), true);
    assert.equal(titleEl.classList.contains('has-unread'), true);

    state.activeConversationId = 'c-closed-unread';
    state.unreadConversationIds.delete('c-closed-unread');
    panel.render(state);
    assert.equal(closedRow.classList.contains('has-unread'), false);
    assert.equal(closedRow.getAttribute('data-gp-unread'), null);
    assert.equal(titleEl.classList.contains('has-unread'), false);
    assert.equal(titleEl.getAttribute('data-gp-unread'), null);

    // Also verify buildPanelMarkup reflects the same 3-level invariant directly
    const cleanMarkup = buildPanelMarkup(state, createDefaultSyncStatus());
    assert.doesNotMatch(cleanMarkup, /has-unread|data-gp-unread="true"|gp-chat-unread/);
  } finally {
    panel.destroy();
  }
});

// =============================================================================
// Native New Chat Trigger Discovery, Blank URL Helpers, Pending Storage & Pill
// =============================================================================

test('findNativeNewChatTrigger and isNativeNewChatTriggerElement resolve Angular, React wrappers, localized labels, /u/N/app?pli=1, and header fallback while excluding invalid scopes', () => {
  // 1. Angular bard-sidenav with data-test-id="new-chat-button"
  {
    const { doc, body } = setupDomEnv('en');
    const sidenav = addEl(body, 'bard-sidenav');
    const btn = addEl(sidenav, 'button', { 'data-test-id': 'new-chat-button' }, 'New chat');
    const found = findNativeNewChatTrigger({ sidebarRoot: sidenav as unknown as HTMLElement, document: doc as unknown as Document, origin: GEMINI_ORIGIN });
    assert.equal(found, btn);
    assert.equal(isNativeNewChatTriggerElement(btn as unknown as Element, sidenav as unknown as HTMLElement, GEMINI_ORIGIN), true);
  }

  // 2. React Base UI wrapper <div data-testid="new-chat-button"><a href="/u/2/app?pli=1"></a></div> unwraps inner clickable
  {
    const { doc, body } = setupDomEnv('en');
    const sidenav = addEl(body, 'nav', { 'aria-label': 'Side navigation' });
    const wrapper = addEl(sidenav, 'div', { 'data-testid': 'new-chat-button' });
    const innerAnchor = addEl(wrapper, 'a', { href: '/u/2/app?pli=1' });
    const found = findNativeNewChatTrigger({ sidebarRoot: sidenav as unknown as HTMLElement, document: doc as unknown as Document, origin: GEMINI_ORIGIN });
    assert.equal(found, innerAnchor);
    assert.equal(isNativeNewChatTriggerElement(innerAnchor as unknown as Element, sidenav as unknown as HTMLElement, GEMINI_ORIGIN), true);
  }

  // 3. Localized New Chat buttons without data-test-id or href (with nested aria-hidden mat-icon)
  for (const [lang, label] of [
    ['en', 'New chat'],
    ['zh-CN', '新对话'],
    ['zh-CN', '发起新对话'],
    ['ko', '새 채팅'],
    ['ja', '新しいチャット'],
    ['fr', 'Nouvelle discussion']
  ]) {
    const { doc, body } = setupDomEnv(lang);
    const sidenav = addEl(body, 'nav');
    // Excluded labels must not steal match
    addEl(sidenav, 'button', {}, 'Search');
    addEl(sidenav, 'button', {}, 'Gems');
    const btn = addEl(sidenav, 'button');
    addEl(btn, 'mat-icon', { 'aria-hidden': 'true' }, 'edit_square');
    btn.appendChild(new DomText(label));
    const found = findNativeNewChatTrigger({ sidebarRoot: sidenav as unknown as HTMLElement, document: doc as unknown as Document, origin: GEMINI_ORIGIN });
    assert.equal(found, btn, `${lang}: ${label}`);
    assert.equal(isNativeNewChatTriggerElement(btn as unknown as Element, sidenav as unknown as HTMLElement, GEMINI_ORIGIN), true);
  }

  // 4. Header fallback when sidebar has no trigger, and strict exclusions (main, chatsList, history "New chat" link, #gemini-projects-host)
  {
    const { doc, body } = setupDomEnv('en');
    const header = addEl(body, 'header');
    const headerLink = addEl(header, 'a', { href: '/u/1/app?pli=1' }, 'Gemini');

    const main = addEl(body, 'main');
    const mainBtn = addEl(main, 'button', { 'data-test-id': 'new-chat-button' }, 'New chat');

    const projectsHost = addEl(body, 'div', { id: PROJECTS_HOST_ID });
    const hostBtn = addEl(projectsHost, 'button', { 'data-test-id': 'new-chat-button' }, 'New chat');

    const sidenav = addEl(body, 'nav');
    const chatsList = addEl(sidenav, 'div', { class: 'chat-list' });
    const historyNamedNewChat = addEl(chatsList, 'a', { href: '/app/conv-123' }, 'New chat');
    const historyTriggerInList = addEl(chatsList, 'button', { 'data-test-id': 'new-chat-button' }, 'New chat');

    const found = findNativeNewChatTrigger({
      sidebarRoot: sidenav as unknown as HTMLElement,
      chatsList: chatsList as unknown as HTMLElement,
      document: doc as unknown as Document,
      origin: GEMINI_ORIGIN
    });
    assert.equal(found, headerLink);

    assert.equal(isNativeNewChatTriggerElement(headerLink as unknown as Element, sidenav as unknown as HTMLElement, chatsList as unknown as HTMLElement, GEMINI_ORIGIN), true);
    assert.equal(isNativeNewChatTriggerElement(mainBtn as unknown as Element, sidenav as unknown as HTMLElement, chatsList as unknown as HTMLElement, GEMINI_ORIGIN), false);
    assert.equal(isNativeNewChatTriggerElement(hostBtn as unknown as Element, sidenav as unknown as HTMLElement, chatsList as unknown as HTMLElement, GEMINI_ORIGIN), false);
    assert.equal(isNativeNewChatTriggerElement(historyNamedNewChat as unknown as Element, sidenav as unknown as HTMLElement, chatsList as unknown as HTMLElement, GEMINI_ORIGIN), false);
    assert.equal(isNativeNewChatTriggerElement(historyTriggerInList as unknown as Element, sidenav as unknown as HTMLElement, chatsList as unknown as HTMLElement, GEMINI_ORIGIN), false);
  }

  // 5. Regression: display:contents / zero-rect wrapper with data-test-id="new-chat-button" unwraps to visible inner clickable
  {
    const { doc, body } = setupDomEnv('en');
    const sidenav = addEl(body, 'bard-sidenav');
    sidenav.setRect({ left: 0, top: 0, width: 260, height: 900 });
    const wrapper = addEl(sidenav, 'side-nav-action-button', { 'data-test-id': 'new-chat-button' });
    wrapper.style.display = 'contents';
    wrapper.setRect({ left: 0, top: 0, width: 0, height: 0 });
    const innerBtn = addEl(wrapper, 'button', { 'aria-label': 'Start' }, 'Start');
    innerBtn.setRect({ left: 12, top: 12, width: 200, height: 40 });

    const found = findNativeNewChatTrigger({
      sidebarRoot: sidenav as unknown as HTMLElement,
      document: doc as unknown as Document,
      origin: GEMINI_ORIGIN
    });
    assert.equal(found, innerBtn);
    assert.equal(isNativeNewChatTriggerElement(innerBtn as unknown as Element, sidenav as unknown as HTMLElement, GEMINI_ORIGIN), true);
  }
});

test('isBlankNewChatUrl and buildBlankNewChatUrl enforce origin/userinfo/empty/# guards and preserve /u/<N>/', () => {
  assert.equal(isBlankNewChatUrl('/app', GEMINI_ORIGIN), true);
  assert.equal(isBlankNewChatUrl('/u/2/app?pli=1', GEMINI_ORIGIN), true);
  assert.equal(isBlankNewChatUrl('/app#', GEMINI_ORIGIN), true);

  for (const invalid of [
    '',
    '   ',
    '#',
    '#frag',
    '/app#conv-1',
    '/app?cid=conv-1',
    '/app/conv-1',
    'https://evil.example/app',
    'https://user@gemini.google.com/app',
    'https://:pass@gemini.google.com/app'
  ]) {
    assert.equal(isBlankNewChatUrl(invalid, GEMINI_ORIGIN), false, invalid);
  }

  assert.equal(buildBlankNewChatUrl('https://gemini.google.com/app/old-chat', GEMINI_ORIGIN), 'https://gemini.google.com/app');
  assert.equal(buildBlankNewChatUrl('https://gemini.google.com/u/3/app/old-chat?hl=en', GEMINI_ORIGIN), 'https://gemini.google.com/u/3/app');
  assert.equal(buildBlankNewChatUrl('https://gemini.google.com/u/0/agent', GEMINI_ORIGIN), 'https://gemini.google.com/u/0/app');
});

test('gp_pending_new_chat_v1 sessionStorage helpers store minimal payload, enforce bounds, and unconditionally remove on consume', () => {
  const backing = new Map<string, string>();
  const removedKeys: string[] = [];
  const storage: PendingNewChatStorageLike = {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, val) => { backing.set(key, val); },
    removeItem: (key) => {
      removedKeys.push(key);
      backing.delete(key);
    }
  };

  // Reject unsafe projectId, invalid userSlot, and invalid TTL
  assert.equal(savePendingNewChatStorage({ projectId: '', userSlot: null, now: 1000, storage }), false);
  assert.equal(savePendingNewChatStorage({ projectId: '__proto__', userSlot: null, now: 1000, storage }), false);
  assert.equal(savePendingNewChatStorage({ projectId: 'proj-1', userSlot: '/u/abc', now: 1000, storage }), false);
  assert.equal(savePendingNewChatStorage({ projectId: 'proj-1', userSlot: '/u/0/', now: 1000, storage }), false);
  assert.equal(savePendingNewChatStorage({ projectId: 'proj-1', userSlot: null, now: 1000, ttlMs: 0, storage }), false);
  assert.equal(savePendingNewChatStorage({ projectId: 'proj-1', userSlot: null, now: 1000, ttlMs: PENDING_NEW_CHAT_TTL_MS + 1, storage }), false);
  assert.equal(backing.size, 0);

  // Valid save stores ONLY { projectId, userSlot, expiresAt }
  assert.equal(savePendingNewChatStorage({ projectId: 'proj-1', userSlot: '/u/2', now: 1000, storage }), true);
  const raw = backing.get(PENDING_NEW_CHAT_STORAGE_KEY);
  assert.ok(raw);
  const parsed = JSON.parse(raw);
  assert.deepEqual(Object.keys(parsed).sort(), ['expiresAt', 'projectId', 'userSlot']);
  assert.deepEqual(parsed, { projectId: 'proj-1', userSlot: '/u/2', expiresAt: 1000 + PENDING_NEW_CHAT_TTL_MS });

  // Single-use consume succeeds on matching userSlot before expiry and removes key; second call returns null
  assert.deepEqual(
    consumePendingNewChatStorage({ expectedUserSlot: '/u/2', now: 5000, storage }),
    { projectId: 'proj-1', userSlot: '/u/2', expiresAt: 1000 + PENDING_NEW_CHAT_TTL_MS }
  );
  assert.equal(backing.has(PENDING_NEW_CHAT_STORAGE_KEY), false);
  assert.equal(consumePendingNewChatStorage({ expectedUserSlot: '/u/2', now: 5000, storage }), null);

  // Unconditional removeItem on mismatch, expiry, and malformed JSON
  savePendingNewChatStorage({ projectId: 'proj-1', userSlot: '/u/2', now: 1000, storage });
  assert.equal(consumePendingNewChatStorage({ expectedUserSlot: '/u/0', now: 2000, storage }), null);
  assert.equal(backing.has(PENDING_NEW_CHAT_STORAGE_KEY), false);

  savePendingNewChatStorage({ projectId: 'proj-1', userSlot: null, now: 1000, storage });
  assert.equal(consumePendingNewChatStorage({ expectedUserSlot: null, now: 1000 + PENDING_NEW_CHAT_TTL_MS, storage }), null);
  assert.equal(backing.has(PENDING_NEW_CHAT_STORAGE_KEY), false);

  backing.set(PENDING_NEW_CHAT_STORAGE_KEY, '{bad-json');
  assert.equal(consumePendingNewChatStorage({ expectedUserSlot: null, now: 2000, storage }), null);
  assert.equal(backing.has(PENDING_NEW_CHAT_STORAGE_KEY), false);

  // clearPendingNewChatStorage cleans up
  savePendingNewChatStorage({ projectId: 'proj-1', userSlot: null, now: 1000, storage });
  clearPendingNewChatStorage(storage);
  assert.equal(backing.has(PENDING_NEW_CHAT_STORAGE_KEY), false);
  assert.ok(removedKeys.every((k) => k === PENDING_NEW_CHAT_STORAGE_KEY));
});

test('pending new chat pill retries positioning via rAF/timeout until composer mounts with layout rect', () => {
  const env = setupDomEnv('en');
  const host = addEl(env.body, 'div', { id: PROJECTS_HOST_ID });
  const shadow = new DomShadowRoot(host, env.doc);
  host.shadowRoot = shadow;
  const overlayHost = addEl(env.body, 'div', { id: 'gemini-projects-overlay' });
  const overlayShadow = new DomShadowRoot(overlayHost, env.doc);
  overlayHost.shadowRoot = overlayShadow;

  const panel = createProjectsPanel({
    shadow: shadow as unknown as ShadowRoot,
    overlayShadow: overlayShadow as unknown as ShadowRoot,
    getSyncStatus: () => createDefaultSyncStatus(),
    onSyncNow: async () => createDefaultSyncStatus(),
    onConnectGoogleDrive: async () => createDefaultSyncStatus(),
    onDisconnectGoogleDrive: async () => createDefaultSyncStatus(),
    onSaveProject: async () => {},
    onToggleProjectPin: async () => {},
    onToggleProjectExpand: () => {},
    onDeleteProject: () => {},
    onToggleCollapse: () => {},
    onToggleIconMotion: () => {},
    getResponseFoldingEnabled: () => true,
    onToggleResponseFolding: () => {},
    onRemoveChatFromProject: async () => {},
    onMoveChatToProject: async () => {},
    onUndoMoveChat: async () => {},
    canRunNativeChatAction: () => false,
    onNativeChatAction: async () => false
  });

  try {
    const project: Project = {
      id: 'p1', name: 'Research', icon: 'default', iconStyle: 'duotone',
      isPinned: false, createdAt: 1, updatedAt: 1, sortIndex: 0
    };
    panel.setPendingNewChatProject(project);
    const pill = overlayShadow.querySelector('.gp-pending-new-chat')!;
    assert.equal(pill.hidden, false);
    assert.equal(pill.style.left, '');
    assert.equal(env.scheduledRafs.size, 1);

    // First rAF fires while composer is still unmounted -> falls back to 80ms timeout
    env.flushRafs();
    assert.equal(pill.style.left, '');
    assert.ok(env.scheduledTimeouts.size >= 1);

    // Mount composer with real layout rect before timeout retry fires
    const inputArea = addEl(env.body, 'input-area-v2');
    inputArea.setRect({ left: 300, top: 700, width: 600, height: 80 });
    const editor = addEl(inputArea, 'div', { contenteditable: 'true', role: 'textbox' });
    editor.setRect({ left: 310, top: 710, width: 580, height: 48 });
    pill.setRect({ left: 0, top: 0, width: 160, height: 28 });

    env.flushTimeouts();
    assert.equal(pill.style.left, '600px');
    assert.equal(pill.style.bottom, '208px');
  } finally {
    panel.destroy();
  }
});
