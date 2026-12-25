import test from 'node:test';
import assert from 'node:assert/strict';
import type { BackgroundRequest, Project } from '../src/shared/types';

const PENDING_NEW_CHAT_STORAGE_KEY = 'gp_pending_new_chat_v1';

const GEMINI_ORIGIN = 'https://gemini.google.com';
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

function parseCompound(compound: string) {
  const rest0 = compound.replace(/:focus-visible/g, '');
  const pseudoFocusVisible = rest0 !== compound;
  let rest = rest0;
  let tag: string | null = null;
  const tagMatch = /^([\w*-]+)/.exec(rest);
  if (tagMatch) {
    tag = tagMatch[1];
    rest = rest.slice(tag.length);
  }
  let id: string | null = null;
  const classes: string[] = [];
  const attrs: Array<{ name: string; op?: '=' | '*=' | '$='; value?: string }> = [];
  while (rest.length > 0) {
    if (rest[0] === '#') {
      const m = /^#([\w-]+)/.exec(rest)!;
      id = m[1];
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '.') {
      const m = /^\.([\w-]+)/.exec(rest)!;
      classes.push(m[1]);
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([\w-]+)(?:([*$]?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest)!;
      attrs.push({ name: m[1], op: m[2] as '=' | '*=' | '$=' | undefined, value: m[3] ?? m[4] ?? m[5] });
      rest = rest.slice(m[0].length);
    } else {
      break;
    }
  }
  return { tag, id, classes, attrs, pseudoFocusVisible };
}

class DomNode {
  parentNode: DomElement | null = null;
  constructor(public readonly nodeType: number) {}
  get parentElement(): DomElement | null { return this.parentNode; }
  get textContent(): string { return ''; }
  set textContent(_v: string) {}
}

class DomText extends DomNode {
  constructor(public data: string) { super(3); }
  override get textContent(): string { return this.data; }
  override set textContent(v: string) { this.data = v; }
}

class DomDocumentFragment extends DomNode {
  readonly childNodes: DomNode[] = [];
  constructor() { super(11); }
  get children(): DomElement[] { return this.childNodes.filter((n): n is DomElement => n instanceof DomElement); }
  get firstElementChild(): DomElement | null { return this.children[0] ?? null; }
  appendChild<T extends DomNode>(child: T): T { this.childNodes.push(child); return child; }
}

class DomElement extends DomNode {
  readonly tagName: string;
  readonly childNodes: DomNode[] = [];
  readonly attributes: Record<string, string> = {};
  readonly style: Record<string, string> & { setProperty?: (k: string, v: string) => void } = {};
  readonly listeners = new Map<string, Array<{ fn: (event: unknown) => void; capture: boolean }>>();
  ownerDocument: MockDocument | null = null;
  shadowRoot: DomShadowRoot | null = null;
  content: DomDocumentFragment | null = null;
  inert = false;
  checked = false;
  value = '';
  disabled = false;
  private rect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null;

  constructor(tagName: string, attributes: Record<string, string> = {}, text = '', ownerDocument: MockDocument | null = null) {
    super(1);
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    for (const [k, v] of Object.entries(attributes)) {
      this.attributes[k] = v;
      if (k === 'disabled') this.disabled = true;
    }
    if (this.tagName === 'TEMPLATE') this.content = new DomDocumentFragment();
    this.style.setProperty = (k: string, v: string) => { this.style[k] = v; };
    if (text) this.appendChild(new DomText(text));
  }

  get children(): DomElement[] { return this.childNodes.filter((n): n is DomElement => n instanceof DomElement); }
  get firstElementChild(): DomElement | null { return this.children[0] ?? null; }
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
  get id() { return this.attributes.id ?? ''; }
  set id(v: string) { this.attributes.id = v; }
  get lang() { return this.attributes.lang ?? ''; }
  get hidden() { return this.attributes.hidden !== undefined; }
  set hidden(v: boolean) { if (v) this.attributes.hidden = ''; else delete this.attributes.hidden; }
  get title() { return this.attributes.title ?? ''; }
  set title(v: string) { this.attributes.title = v; }
  get type() { return this.attributes.type ?? ''; }
  set type(v: string) { this.attributes.type = v; }
  get className() { return this.attributes.class ?? ''; }
  set className(v: string) { this.attributes.class = v; }
  get offsetWidth() { return this.rect?.width ?? 0; }

  get isConnected(): boolean {
    let cur: DomNode | null = this;
    while (cur) {
      if (this.ownerDocument && (cur === this.ownerDocument.documentElement || cur === this.ownerDocument.body)) return true;
      if (cur instanceof DomShadowRoot) return cur.host.isConnected;
      cur = cur.parentNode;
    }
    return false;
  }

  get dataset(): Record<string, string | undefined> {
    return new Proxy(this.attributes, {
      get: (target, prop: string) => target[`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`],
      set: (target, prop: string, val: string) => {
        target[`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`] = String(val);
        return true;
      },
      deleteProperty: (target, prop: string) => {
        delete target[`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`];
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
      remove: (...names: string[]) => setClasses(getClasses().filter((c) => !names.includes(c))),
      toggle: (name: string, force?: boolean) => {
        const has = getClasses().includes(name);
        const next = force === undefined ? !has : force;
        if (next && !has) setClasses([...getClasses(), name]);
        else if (!next && has) setClasses(getClasses().filter((c) => c !== name));
        return next;
      }
    };
  }

  override get textContent(): string { return this.childNodes.map((c) => c.textContent).join(''); }
  override set textContent(v: string) { this.replaceChildren(); if (v) this.appendChild(new DomText(v)); }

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

  insertAdjacentHTML(_position: 'beforeend', html: string) {
    for (const node of parseHtmlToNodes(html, this.ownerDocument)) this.appendChild(node);
  }

  getAttribute(name: string) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
  setAttribute(name: string, value: string) {
    this.attributes[name] = String(value);
    if (name === 'disabled') this.disabled = true;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
    if (name === 'disabled') this.disabled = false;
  }
  hasAttribute(name: string) { return Object.prototype.hasOwnProperty.call(this.attributes, name); }
  toggleAttribute(name: string, force?: boolean) {
    const next = force === undefined ? !this.hasAttribute(name) : force;
    if (next) this.setAttribute(name, ''); else this.removeAttribute(name);
    return next;
  }

  attachShadow(_init: { mode: string }) {
    this.shadowRoot = new DomShadowRoot(this, this.ownerDocument);
    return this.shadowRoot;
  }

  getRootNode(): DomNode {
    let cur: DomNode = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur;
  }

  contains(node: DomNode | null): boolean {
    if (!node) return false;
    if (node === this) return true;
    return this.childNodes.some((c) => (c instanceof DomElement ? c.contains(node) : c === node));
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
      if (attr.op === '$=' && (!attr.value || !actual.endsWith(attr.value))) return false;
    }
    return true;
  }

  private matchesChain(tokens: Array<{ combinator: ' ' | '>'; compound: string }>, index: number): boolean {
    if (index < 0) return true;
    if (!this.matchesCompound(tokens[index].compound)) return false;
    if (index === 0) return true;
    if (tokens[index].combinator === '>') return Boolean(this.parentElement?.matchesChain(tokens, index - 1));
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

  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): DomElement[] {
    const out: DomElement[] = [];
    for (const child of this.children) {
      if (child.matches(selector)) out.push(child);
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }

  appendChild<T extends DomNode>(child: T): T { return this.insertBefore(child, null); }
  insertBefore<T extends DomNode>(child: T, reference: DomNode | null): T {
    if (child === reference) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    const index = reference ? this.childNodes.indexOf(reference) : this.childNodes.length;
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
  remove() { this.parentNode?.removeChild(this); }

  addEventListener(type: string, fn: (event: unknown) => void, options?: boolean | { capture?: boolean; signal?: AbortSignal }) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const signal = typeof options === 'object' ? options?.signal : undefined;
    if (signal?.aborted) return;
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
    signal?.addEventListener('abort', () => {
      this.listeners.set(type, (this.listeners.get(type) ?? []).filter((e) => e.fn !== fn || e.capture !== capture));
    });
  }

  removeEventListener(type: string, fn: (event: unknown) => void, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((e) => e.fn !== fn || e.capture !== capture));
  }

  dispatchMouseClick(isTrusted = true) {
    const path: DomNode[] = [];
    let cur: DomNode | null = this;
    while (cur) {
      path.push(cur);
      if (cur instanceof DomShadowRoot) cur = cur.host;
      else cur = cur.parentNode;
    }
    const event = {
      type: 'click',
      isTrusted,
      target: this,
      currentTarget: this,
      button: 0,
      detail: 1,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this._stopped = true; },
      stopImmediatePropagation() { this._immediateStopped = true; this._stopped = true; },
      _stopped: false,
      _immediateStopped: false,
      composedPath: () => path
    };
    const ancestors = [...path].reverse();
    for (const node of ancestors) {
      if (!(node instanceof DomElement)) continue;
      for (const entry of node.listeners.get('click') ?? []) {
        if (entry.capture) entry.fn(event);
        if (event._immediateStopped) return;
      }
      if (event._stopped) return;
    }
    for (const node of path) {
      if (!(node instanceof DomElement)) continue;
      for (const entry of node.listeners.get('click') ?? []) {
        if (!entry.capture) entry.fn(event);
        if (event._immediateStopped) return;
      }
      if (event._stopped) return;
    }
    this.ownerDocument?.dispatchDocumentClick(event);
  }

  click() { this.dispatchMouseClick(false); }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  animate() { return { finished: Promise.resolve(), cancel() {} }; }
  setRect(rect: { left: number; top: number; width: number; height: number }) {
    this.rect = { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height };
  }
  getBoundingClientRect() { return this.rect ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}

class DomAnchor extends DomElement {
  constructor(attributes: Record<string, string> = {}, text = '', ownerDocument: MockDocument | null = null) {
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
  constructor(host: DomElement, ownerDocument: MockDocument | null) {
    super('#shadow-root', {}, '', ownerDocument);
    this.host = host;
  }
  getElementById(id: string) { return this.querySelector(`#${id}`); }
  override getRootNode(): DomNode { return this; }
}

function parseHtmlToNodes(html: string, ownerDocument: MockDocument | null): DomNode[] {
  const root = new DomElement('div', {}, '', ownerDocument);
  const stack: DomElement[] = [root];
  const tokenRegex = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(html)) !== null) {
    const current = stack[stack.length - 1];
    if (match[1]) {
      const closeTag = match[1].toUpperCase();
      while (stack.length > 1) {
        if (stack.pop()!.tagName === closeTag) break;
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
      const el = tag === 'a' ? new DomAnchor(attrs, '', ownerDocument) : new DomElement(tag, attrs, '', ownerDocument);
      current.appendChild(el);
      if (!selfClosing) stack.push(el);
    } else if (match[5]) {
      const text = decodeHtmlEntities(match[5]);
      if (text) current.appendChild(new DomText(text));
    }
  }
  return [...root.childNodes];
}

class MockDocument {
  documentElement: DomElement;
  head: DomElement;
  body: DomElement;
  activeElement: DomElement | null = null;
  visibilityState = 'visible';
  readonly listeners = new Map<string, Array<{ fn: (event: unknown) => void; capture: boolean }>>();

  constructor(public readonly defaultView: MockWindow, lang = 'en') {
    this.documentElement = new DomElement('html', { lang }, '', this);
    this.head = new DomElement('head', {}, '', this);
    this.body = new DomElement('body', {}, '', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) { return tag === 'a' ? new DomAnchor({}, '', this) : new DomElement(tag, {}, '', this); }
  getElementById(id: string) { return this.documentElement.querySelector(`#${id}`); }
  getElementsByTagName(tag: string) { return tag === '*' ? this.documentElement.querySelectorAll('*') : this.documentElement.querySelectorAll(tag); }
  querySelector(selector: string) { return this.documentElement.querySelector(selector); }
  querySelectorAll(selector: string) { return this.documentElement.querySelectorAll(selector); }
  addEventListener(type: string, fn: (event: unknown) => void, options?: boolean | { capture?: boolean; signal?: AbortSignal }) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const signal = typeof options === 'object' ? options?.signal : undefined;
    if (signal?.aborted) return;
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (event: unknown) => void, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((e) => e.fn !== fn || e.capture !== capture));
  }
  dispatchDocumentClick(event: { _stopped?: boolean; _immediateStopped?: boolean }) {
    for (const entry of this.listeners.get('click') ?? []) {
      if (entry.capture) entry.fn(event);
      if (event._immediateStopped) return;
    }
    if (event._stopped) return;
    for (const entry of this.listeners.get('click') ?? []) {
      if (!entry.capture) entry.fn(event);
      if (event._immediateStopped) return;
    }
  }
}

class MockNavigation {
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  addEventListener(type: string, fn: (event: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  emitCurrentEntryChange(navigationType = 'push') {
    for (const fn of this.listeners.get('currententrychange') ?? []) fn({ navigationType });
  }
}

class MockWindow {
  innerWidth = 1280;
  innerHeight = 900;
  assignedUrls: string[] = [];
  readonly navigation = new MockNavigation();
  readonly sessionStore = new Map<string, string>();
  readonly sessionStorage = {
    getItem: (k: string) => this.sessionStore.get(k) ?? null,
    setItem: (k: string, v: string) => { this.sessionStore.set(k, String(v)); },
    removeItem: (k: string) => { this.sessionStore.delete(k); }
  };
  readonly location: {
    origin: string;
    href: string;
    pathname: string;
    assign: (url: string) => void;
  };
  readonly timeouts = new Map<number, { fn: () => void; delay: number }>();
  readonly intervals = new Set<number>();
  private timerId = 1;
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(initialHref: string) {
    const self = this;
    const initial = new URL(initialHref);
    this.location = {
      origin: initial.origin,
      href: initial.href,
      pathname: initial.pathname,
      assign: (url: string) => {
        const resolved = new URL(url, self.location.href);
        self.assignedUrls.push(resolved.href);
      }
    };
  }

  navigateTo(url: string, navigationType = 'push') {
    const next = new URL(url, this.location.href);
    this.location.href = next.href;
    this.location.pathname = next.pathname;
    this.navigation.emitCurrentEntryChange(navigationType);
  }

  getComputedStyle(el: DomElement) { return { transitionDuration: '', ...el.style }; }
  matchMedia() { return { matches: true, addEventListener() {}, removeEventListener() {} }; }
  setTimeout(fn: () => void, delay = 0) {
    const id = this.timerId++;
    this.timeouts.set(id, { fn, delay });
    return id;
  }
  clearTimeout(id: number) { this.timeouts.delete(id); }
  setInterval(_fn: () => void) { const id = this.timerId++; this.intervals.add(id); return id; }
  clearInterval(id: number) { this.intervals.delete(id); }
  requestAnimationFrame(fn: () => void) {
    const id = this.timerId++;
    this.timeouts.set(id, { fn, delay: 0 });
    return id;
  }
  cancelAnimationFrame(id: number) { this.timeouts.delete(id); }
  addEventListener(type: string, fn: (event: unknown) => void, options?: { signal?: AbortSignal }) {
    if (options?.signal?.aborted) return;
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (event: unknown) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  dispatchEvent(event: unknown) {
    const type = (event as { type?: string })?.type;
    if (type === 'vite:preloadError') {
      throw (event as { payload?: unknown })?.payload ?? new Error('vite:preloadError');
    }
    return true;
  }
  flushTimeouts(maxDelay = Number.POSITIVE_INFINITY) {
    const ready = Array.from(this.timeouts.entries()).filter(([, item]) => item.delay <= maxDelay);
    for (const [id] of ready) this.timeouts.delete(id);
    for (const [, { fn }] of ready) fn();
  }
}

function addEl(parent: DomElement, tag: string, attributes: Record<string, string> = {}, text = '') {
  const el = tag === 'a'
    ? new DomAnchor(attributes, text, parent.ownerDocument)
    : new DomElement(tag, attributes, text, parent.ownerDocument);
  return parent.appendChild(el);
}

test('content integration: native unread preservation, 3-level unread lifecycle, and existing-chat New Chat auto-assignment', async (t) => {
  const store = new Map<string, unknown>();
  const storageListeners: Array<(changes: Record<string, { newValue: unknown; oldValue?: unknown }>, area: string) => void> = [];
  const local = {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (keys == null) return Object.fromEntries(store.entries());
      if (typeof keys === 'string') return store.has(keys) ? { [keys]: store.get(keys) } : {};
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (store.has(k)) out[k] = store.get(k);
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(keys)) out[k] = store.has(k) ? store.get(k) : def;
      return out;
    },
    async set(items: Record<string, unknown>) {
      const changes: Record<string, { newValue: unknown; oldValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store.get(k), newValue: structuredClone(v) };
        store.set(k, structuredClone(v));
      }
      for (const listener of storageListeners) listener(changes, 'local');
    },
    async remove(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    }
  };
  let service!: ReturnType<Awaited<typeof import('../src/background/service')>['createBackgroundService']>;
  t.after(() => service?.dispose());

  const sentMessages: BackgroundRequest[] = [];
  const win = new MockWindow(`${GEMINI_ORIGIN}/app/old-chat`);
  const doc = new MockDocument(win, 'en');

  const observers: Array<{ callback: MutationCallback; target: DomElement }> = [];
  class MockMutationObserver {
    constructor(private readonly callback: MutationCallback) {}
    observe(target: DomElement) { observers.push({ callback: this.callback, target }); }
    disconnect() {}
  }

  const globals: Record<string, unknown> = {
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
    MutationObserver: MockMutationObserver,
    CSS: { escape: (v: string) => v.replace(/[^a-zA-Z0-9_-]/g, '\\$&') },
    chrome: {
      runtime: {
        getManifest: () => ({ version: '3.2.0' }),
        sendMessage: async (req: BackgroundRequest) => {
          sentMessages.push(req);
          return service.handleMessage(req);
        }
      },
      storage: {
        local,
        onChanged: {
          addListener: (fn: (changes: Record<string, { newValue: unknown; oldValue?: unknown }>, area: string) => void) => {
            storageListeners.push(fn);
          }
        }
      }
    }
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  const { createBackgroundService } = await import('../src/background/service');
  service = createBackgroundService({ local });

  const project: Project = {
    id: 'proj-1', name: 'Research', icon: 'default', iconStyle: 'duotone',
    isPinned: false, createdAt: 1, updatedAt: 1, sortIndex: 0
  };
  await service.handleMessage({ type: 'upsertProject', project, editing: false });
  await service.handleMessage({
    type: 'moveChat',
    conversationId: 'chat-in-folder',
    projectId: 'proj-1',
    metadata: { conversationId: 'chat-in-folder', title: 'Old Title', lastUrl: `${GEMINI_ORIGIN}/app/chat-in-folder` }
  });

  // Build realistic Gemini Base UI sidebar DOM
  const sideNav = addEl(doc.body, 'div', { 'data-test-id': 'side-nav' });
  const sidebar = addEl(sideNav, 'nav', { 'aria-label': 'Side navigation' });
  sidebar.setRect({ left: 0, top: 0, width: 260, height: 900 });

  const newChatWrapper = addEl(sidebar, 'div', { 'data-test-id': 'new-chat-button' });
  const newChatBtn = addEl(newChatWrapper, 'button', { 'aria-label': 'New chat' }, 'New chat');
  newChatBtn.setRect({ left: 12, top: 12, width: 120, height: 36 });
  newChatBtn.addEventListener('click', () => {
    win.navigateTo(`${GEMINI_ORIGIN}/app`);
  });

  const section = addEl(sidebar, 'section');
  const heading = addEl(section, 'h2', {}, 'All');
  heading.setRect({ left: 12, top: 80, width: 200, height: 24 });
  const chatsList = addEl(section, 'nav', { 'aria-label': 'Recent chats' });
  chatsList.setRect({ left: 0, top: 110, width: 260, height: 600 });

  // Assigned unread chat in folder (title + unread badge dot with text)
  const folderNativeRow = addEl(chatsList, 'div', { 'data-test-id': 'conversation' });
  folderNativeRow.setRect({ left: 0, top: 110, width: 240, height: 36 });
  const folderNativeLink = addEl(folderNativeRow, 'a', { href: '/app/chat-in-folder' });
  addEl(folderNativeLink, 'span', { class: 'title-text' }, 'Clean Folder Chat');
  const folderBadgeHost = addEl(folderNativeLink, 'remy-goal-status-badge');
  const folderUnreadDot = addEl(folderBadgeHost, 'span', { class: 'badge-icon unread', 'aria-hidden': 'true' }, 'dot');

  // Unassigned native unread chat outside folders
  const nativeUnreadRow = addEl(chatsList, 'div', { 'data-test-id': 'conversation' });
  nativeUnreadRow.setRect({ left: 0, top: 150, width: 240, height: 36 });
  const nativeUnreadLink = addEl(nativeUnreadRow, 'a', { href: '/app/chat-native-unread' });
  addEl(nativeUnreadLink, 'span', { class: 'title-text' }, 'Native Unread');
  const nativeBadgeHost = addEl(nativeUnreadLink, 'remy-goal-status-badge');
  const nativeUnreadDot = addEl(nativeBadgeHost, 'span', { class: 'badge-icon unread', 'aria-hidden': 'true' });

  // Spy for any synthetic hover/click events on unassigned native unread chat
  let syntheticNativeEvents = 0;
  for (const el of [nativeUnreadRow, nativeUnreadLink, nativeBadgeHost, nativeUnreadDot]) {
    for (const evt of ['click', 'mouseenter', 'mouseover', 'pointerover']) {
      el.addEventListener(evt, () => { syntheticNativeEvents += 1; });
    }
  }

  // Boot content script
  await import('../src/content/index');
  // Allow bootstrap async getState + scheduled initial rescan(0) to execute
  await new Promise((resolve) => setTimeout(resolve, 20));
  win.flushTimeouts(0);
  await new Promise((resolve) => setTimeout(resolve, 20));

  // Metadata title does not leak badge text; native unread outside folders is untouched
  const upsertMsg = sentMessages.find((m) => m.type === 'upsertChatRefs');
  assert.ok(upsertMsg && upsertMsg.type === 'upsertChatRefs');
  assert.equal(upsertMsg.chats.find((c) => c.conversationId === 'chat-in-folder')?.title, 'Clean Folder Chat');

  assert.equal(folderNativeRow.getAttribute('data-gp-native-hidden'), 'true');
  assert.equal(nativeUnreadRow.getAttribute('data-gp-native-hidden'), null);
  assert.equal(nativeUnreadDot.parentElement, nativeBadgeHost);
  assert.equal(nativeUnreadDot.getAttribute('hidden'), null);
  assert.equal(syntheticNativeEvents, 0);

  // 3-level panel unread UI (collapsed project -> collapsed section; expanded chat -> .gp-chat-unread)
  const panelShadow = doc.getElementById('gemini-projects-host')!.shadowRoot!;
  const projectRow = panelShadow.querySelector('[data-gp-project-id="proj-1"] .gp-project-row')!;
  assert.equal(projectRow.classList.contains('has-unread'), true);

  // Expand proj-1 and collapse Projects section to check all levels
  projectRow.dispatchMouseClick(true);
  assert.ok(panelShadow.querySelector('[data-gp-chat-id="chat-in-folder"] .gp-chat-unread'));
  const sectionHeader = panelShadow.querySelector('[data-gp-action="toggle-section"]')!;
  sectionHeader.dispatchMouseClick(true);
  assert.equal(sectionHeader.classList.contains('collapsed'), true);
  assert.equal(sectionHeader.classList.contains('has-unread'), true);

  // Detached removedNodes mutation on folderBadgeHost clears unread in panel
  folderBadgeHost.removeChild(folderUnreadDot);
  const chatsObserverEntry = observers.find((o) => o.target === chatsList)!;
  assert.ok(chatsObserverEntry);
  chatsObserverEntry.callback([
    {
      type: 'childList',
      target: folderBadgeHost as unknown as Node,
      addedNodes: [] as unknown as NodeList,
      removedNodes: [folderUnreadDot] as unknown as NodeList
    } as unknown as MutationRecord
  ], {} as MutationObserver);
  win.flushTimeouts(400);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(projectRow.classList.contains('has-unread'), false);
  assert.equal(sectionHeader.classList.contains('has-unread'), false);
  assert.equal(panelShadow.querySelector('[data-gp-chat-id="chat-in-folder"] .gp-chat-unread'), null);
  assert.equal(nativeUnreadRow.getAttribute('data-gp-native-hidden'), null);
  assert.equal(syntheticNativeEvents, 0);

  // Click folder New Chat from existing chat (/app/old-chat) -> /app -> pill -> /app/brand-new-chat auto-assign
  const overlayShadow = doc.getElementById('gemini-projects-overlay')!.shadowRoot!;
  const projEl = panelShadow.querySelector('[data-gp-project-id="proj-1"]');
  const dumpTree = (el: DomElement, depth = 0): string =>
    `${' '.repeat(depth * 2)}<${el.tagName.toLowerCase()} id="${el.id}" class="${el.className}" proj="${el.getAttribute('data-gp-project-id') ?? ''}">\n` +
    el.children.map((c) => dumpTree(c, depth + 1)).join('');
  assert.ok(projEl, `proj-1 element should exist in panelShadow:\n${dumpTree(panelShadow)}`);
  const newChatInFolderBtn = projEl.querySelector('[data-gp-action="new-chat-in-project"]');
  assert.ok(newChatInFolderBtn, `new-chat-in-project button missing; projEl children=${projEl.children.map((c) => c.className).join(',')}`);
  newChatInFolderBtn.dispatchMouseClick(true);

  assert.equal(win.location.pathname, '/app');
  const pill = overlayShadow.querySelector('.gp-pending-new-chat')!;
  assert.equal(pill.hidden, false);

  // Synthetic click on native history link must NOT disarm pending new chat
  nativeUnreadLink.dispatchMouseClick(false);
  assert.equal(pill.hidden, false);

  // Simulate user sending first message on /app -> SPA route changes to /app/brand-new-chat
  win.navigateTo(`${GEMINI_ORIGIN}/app/brand-new-chat`);
  await new Promise((resolve) => setTimeout(resolve, 20));

  const moveNewChatMsg = sentMessages.find((m) => m.type === 'moveChat' && m.conversationId === 'brand-new-chat');
  assert.ok(moveNewChatMsg && moveNewChatMsg.type === 'moveChat');
  assert.equal(moveNewChatMsg.projectId, 'proj-1');
  assert.equal(pill.hidden, true);
  assert.ok(panelShadow.querySelector('[data-gp-chat-id="brand-new-chat"]'));

  // Trusted click on native history link DOES disarm pending new chat
  win.navigateTo(`${GEMINI_ORIGIN}/app/old-chat`);
  const getNewChatBtn = () => panelShadow.querySelector('[data-gp-project-id="proj-1"] [data-gp-action="new-chat-in-project"]')!;
  getNewChatBtn().dispatchMouseClick(true);
  assert.equal(pill.hidden, false);
  nativeUnreadLink.dispatchMouseClick(true);
  assert.equal(pill.hidden, true);

  // Unread lifecycle scenario 1: background streaming completion without native unread badge
  // Click folder New chat from /app/old-chat -> /app -> /app/c-new auto-assigned while .badge-icon.in-progress
  // -> switch to /app/old-chat while generating -> remove .badge-icon.in-progress with NO .badge-icon.unread
  win.navigateTo(`${GEMINI_ORIGIN}/app/old-chat`);
  getNewChatBtn().dispatchMouseClick(true);
  assert.equal(win.location.pathname, '/app');

  const cNewRow = addEl(chatsList, 'div', { 'data-test-id': 'conversation' });
  cNewRow.setRect({ left: 0, top: 190, width: 240, height: 36 });
  const cNewLink = addEl(cNewRow, 'a', { href: '/app/c-new' });
  addEl(cNewLink, 'span', { class: 'title-text' }, 'Background Stream Chat');
  const cNewBadgeHost = addEl(cNewLink, 'remy-goal-status-badge');
  const cNewInProgress = addEl(cNewBadgeHost, 'span', { class: 'badge-icon in-progress spinning' });

  win.navigateTo(`${GEMINI_ORIGIN}/app/c-new`);
  await new Promise((resolve) => setTimeout(resolve, 20));
  chatsObserverEntry.callback([
    {
      type: 'childList',
      target: chatsList as unknown as Node,
      addedNodes: [cNewRow] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList
    } as unknown as MutationRecord
  ], {} as MutationObserver);
  win.flushTimeouts(400);
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Verify c-new auto-assigned and hidden in native list, NOT unread while generating
  assert.equal(cNewRow.getAttribute('data-gp-native-hidden'), 'true');
  assert.equal(panelShadow.querySelector('[data-gp-chat-id="c-new"] .gp-chat-unread'), null);

  // Switch back to /app/old-chat while c-new is still generating
  win.navigateTo(`${GEMINI_ORIGIN}/app/old-chat`);
  win.flushTimeouts(400);

  // Generation completes WITHOUT Gemini adding .badge-icon.unread
  cNewBadgeHost.removeChild(cNewInProgress);
  chatsObserverEntry.callback([
    {
      type: 'childList',
      target: cNewBadgeHost as unknown as Node,
      addedNodes: [] as unknown as NodeList,
      removedNodes: [cNewInProgress] as unknown as NodeList
    } as unknown as MutationRecord
  ], {} as MutationObserver);
  // Synchronous completion detection should schedule immediate 0ms rescan
  assert.ok(Array.from(win.timeouts.values()).some((item) => item.delay === 0));
  win.flushTimeouts(0);
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Expanded chat row shows unread dot
  const cNewChatItem = panelShadow.querySelector('[data-gp-chat-id="c-new"]')!;
  assert.equal(cNewChatItem.getAttribute('data-gp-unread'), 'true');
  assert.ok(cNewChatItem.querySelector('.gp-chat-unread'));

  // Collapse folder -> folder row shows unread dot; section header (already collapsed) shows unread dot
  const getProjRow = () => panelShadow.querySelector('[data-gp-project-id="proj-1"] .gp-project-row')!;
  const getSectionHeader = () => panelShadow.querySelector('[data-gp-action="toggle-section"]')!;
  getProjRow().dispatchMouseClick(true);
  assert.equal(getProjRow().classList.contains('has-unread'), true);
  assert.equal(getProjRow().getAttribute('data-gp-unread'), 'true');
  assert.equal(getSectionHeader().classList.contains('collapsed'), true);
  assert.equal(getSectionHeader().classList.contains('has-unread'), true);
  assert.ok(getSectionHeader().querySelector('.gp-section-unread'));

  // Unread lifecycle scenario 2: latched unread survives sidebar collapse (width: 0) and re-expansion
  sidebar.setRect({ left: 0, top: 0, width: 0, height: 900 });
  chatsList.setRect({ left: 0, top: 110, width: 0, height: 600 });
  heading.setRect({ left: 12, top: 80, width: 0, height: 24 });
  win.flushTimeouts(400);
  // Re-run rescan via focus lifecycle equivalent
  for (const fn of win.listeners.get('focus') ?? []) fn({});
  win.flushTimeouts(0);
  assert.equal(doc.getElementById('gemini-projects-host') === null, true, 'Projects panel should unmount when sidebar collapses');

  sidebar.setRect({ left: 0, top: 0, width: 260, height: 900 });
  chatsList.setRect({ left: 0, top: 110, width: 260, height: 600 });
  heading.setRect({ left: 12, top: 80, width: 200, height: 24 });
  for (const fn of win.listeners.get('focus') ?? []) fn({});
  win.flushTimeouts(0);
  await new Promise((resolve) => setTimeout(resolve, 10));

  const restoredShadow = doc.getElementById('gemini-projects-host')!.shadowRoot!;
  const restoredProjRow = restoredShadow.querySelector('[data-gp-project-id="proj-1"] .gp-project-row')!;
  const restoredSectionHeader = restoredShadow.querySelector('[data-gp-action="toggle-section"]')!;
  assert.equal(restoredProjRow.classList.contains('has-unread'), true);
  assert.equal(restoredSectionHeader.classList.contains('has-unread'), true);
  assert.ok(restoredSectionHeader.querySelector('.gp-section-unread'));

  // Expand folder and click c-new -> clears all 3 levels
  restoredProjRow.dispatchMouseClick(true);
  assert.ok(restoredShadow.querySelector('[data-gp-chat-id="c-new"] .gp-chat-unread'));
  win.navigateTo(`${GEMINI_ORIGIN}/app/c-new`);
  win.flushTimeouts(0);
  assert.equal(restoredShadow.querySelector('[data-gp-chat-id="c-new"] .gp-chat-unread'), null);
  assert.equal(restoredProjRow.classList.contains('has-unread'), false);
  assert.equal(restoredSectionHeader.classList.contains('has-unread'), false);

  // Unread lifecycle scenario 3: completion while active followed by switch 50ms later does NOT falsely mark unread
  const cActiveRow = addEl(chatsList, 'div', { 'data-test-id': 'conversation' });
  cActiveRow.setRect({ left: 0, top: 230, width: 240, height: 36 });
  const cActiveLink = addEl(cActiveRow, 'a', { href: '/app/c-active-finish' });
  addEl(cActiveLink, 'span', { class: 'title-text' }, 'Active Finish Chat');
  const cActiveBadgeHost = addEl(cActiveLink, 'remy-goal-status-badge');
  const cActiveInProgress = addEl(cActiveBadgeHost, 'span', { class: 'badge-icon in-progress spinning' });

  await service.handleMessage({
    type: 'moveChat',
    conversationId: 'c-active-finish',
    projectId: 'proj-1',
    metadata: { conversationId: 'c-active-finish', title: 'Active Finish Chat', lastUrl: `${GEMINI_ORIGIN}/app/c-active-finish` }
  });
  win.navigateTo(`${GEMINI_ORIGIN}/app/c-active-finish`);
  const activeChatsObserver = observers.filter((o) => o.target === chatsList).at(-1)!;
  activeChatsObserver.callback([
    {
      type: 'childList',
      target: chatsList as unknown as Node,
      addedNodes: [cActiveRow] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList
    } as unknown as MutationRecord
  ], {} as MutationObserver);
  win.flushTimeouts(400);

  // Finish streaming while user is still viewing c-active-finish
  cActiveBadgeHost.removeChild(cActiveInProgress);
  activeChatsObserver.callback([
    {
      type: 'childList',
      target: cActiveBadgeHost as unknown as Node,
      addedNodes: [] as unknown as NodeList,
      removedNodes: [cActiveInProgress] as unknown as NodeList
    } as unknown as MutationRecord
  ], {} as MutationObserver);

  // User switches away 50ms later before rescan timer flushes
  win.navigateTo(`${GEMINI_ORIGIN}/app/old-chat`);
  win.flushTimeouts(400);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(restoredShadow.querySelector('[data-gp-chat-id="c-active-finish"] .gp-chat-unread'), null);
  assert.equal(restoredProjRow.classList.contains('has-unread'), false);

  // Re-point panelShadow/getNewChatBtn to the restored shadow root after collapse/re-expand
  const getRestoredNewChatBtn = () => restoredShadow.querySelector('[data-gp-project-id="proj-1"] [data-gp-action="new-chat-in-project"]')!;

  // Fallback navigation when no native trigger exists preserves /u/<N>/ and writes minimal gp_pending_new_chat_v1
  newChatWrapper.remove();
  win.navigateTo(`${GEMINI_ORIGIN}/u/2/app/old-chat`);
  getRestoredNewChatBtn().dispatchMouseClick(true);
  win.flushTimeouts(1500);
  assert.equal(win.assignedUrls.at(-1), `${GEMINI_ORIGIN}/u/2/app`);
  const storedRaw = win.sessionStorage.getItem(PENDING_NEW_CHAT_STORAGE_KEY);
  assert.ok(storedRaw);
  const stored = JSON.parse(storedRaw);
  assert.deepEqual(Object.keys(stored).sort(), ['expiresAt', 'projectId', 'userSlot']);
  assert.equal(stored.projectId, 'proj-1');
  assert.equal(stored.userSlot, '/u/2');
});
