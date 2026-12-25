import assert from 'node:assert/strict';

export const DEFAULT_GEMINI_ORIGIN = 'https://gemini.google.com';

const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

const SVG_TAGS = new Set([
  'svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline',
  'polygon', 'defs', 'mask', 'clippath', 'ellipse', 'use', 'lineargradient', ' radialgradient', 'stop'
]);

function camelToKebab(value: string): string {
  if (value.startsWith('--')) return value;
  return value.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function dataAttrToCamel(attrName: string): string {
  return attrName.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function camelToDataAttr(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

export function cssEscape(value: string): string {
  const str = String(value);
  if (str.length === 0) return '';
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    const ch = str[i];
    if (code === 0x0000) {
      out += '\uFFFD';
    } else if (
      (code >= 0x0001 && code <= 0x001f) ||
      code === 0x007f ||
      (i === 0 && code >= 0x0030 && code <= 0x0039) ||
      (i === 1 && code >= 0x0030 && code <= 0x0039 && str.charCodeAt(0) === 0x002d)
    ) {
      out += `\\${code.toString(16)} `;
    } else if (i === 0 && str.length === 1 && code === 0x002d) {
      out += `\\${ch}`;
    } else if (
      code >= 0x0080 ||
      code === 0x002d ||
      code === 0x005f ||
      (code >= 0x0030 && code <= 0x0039) ||
      (code >= 0x0041 && code <= 0x005a) ||
      (code >= 0x0061 && code <= 0x007a)
    ) {
      out += ch;
    } else {
      out += `\\${ch}`;
    }
  }
  return out;
}

function unescapeCss(raw: string): string {
  return raw.replace(/\\([0-9a-fA-F]{1,6}\s?|.)/g, (_, seq: string) => {
    if (/^[0-9a-fA-F]{1,6}\s?$/.test(seq) && seq.length > 1) {
      return String.fromCodePoint(parseInt(seq.trim(), 16));
    }
    return seq;
  });
}

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#96;/g, '`')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, '\u00A0')
    .replace(/&amp;/g, '&');
}

export interface FixtureEventInit {
  bubbles?: boolean;
  cancelable?: boolean;
  composed?: boolean;
  detail?: number;
  button?: number;
  clientX?: number;
  clientY?: number;
  key?: string;
  code?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  relatedTarget?: unknown;
  pointerType?: string;
  propertyName?: string;
  data?: string | null;
  inputType?: string;
  dataTransfer?: {
    effectAllowed: string;
    dropEffect: string;
    setData: (format: string, data: string) => void;
    getData: (format: string) => string;
  } | null;
}

export class FixtureEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  target: unknown = null;
  currentTarget: unknown = null;
  eventPhase = 0;
  defaultPrevented = false;
  propagationStopped = false;
  immediatePropagationStopped = false;
  private path: FixtureEventTarget[] = [];

  constructor(type: string, init: FixtureEventInit = {}) {
    this.type = type;
    this.bubbles = init.bubbles ?? false;
    this.cancelable = init.cancelable ?? false;
    this.composed = init.composed ?? true;
  }

  preventDefault(): void {
    if (this.cancelable) {
      this.defaultPrevented = true;
    }
  }

  stopPropagation(): void {
    this.propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.propagationStopped = true;
    this.immediatePropagationStopped = true;
  }

  composedPath(): FixtureEventTarget[] {
    return [...this.path];
  }

  /** @internal */
  _setPath(path: FixtureEventTarget[]): void {
    this.path = path;
  }
}

export class FixtureCustomEvent<T = unknown> extends FixtureEvent {
  readonly detail: T;
  constructor(type: string, init: FixtureEventInit & { detail?: T } = {}) {
    super(type, init);
    this.detail = (init.detail ?? null) as T;
  }
}

export class FixtureMouseEvent extends FixtureEvent {
  readonly detail: number;
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly relatedTarget: unknown;
  readonly dataTransfer: FixtureEventInit['dataTransfer'];

  constructor(type: string, init: FixtureEventInit = {}) {
    super(type, { composed: true, ...init });
    this.detail = init.detail ?? 0;
    this.button = init.button ?? 0;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.ctrlKey = init.ctrlKey ?? false;
    this.shiftKey = init.shiftKey ?? false;
    this.altKey = init.altKey ?? false;
    this.metaKey = init.metaKey ?? false;
    this.relatedTarget = init.relatedTarget ?? null;
    this.dataTransfer = init.dataTransfer ?? null;
  }
}

export class FixturePointerEvent extends FixtureMouseEvent {
  readonly pointerType: string;
  constructor(type: string, init: FixtureEventInit = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? 'mouse';
  }
}

export class FixtureKeyboardEvent extends FixtureEvent {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;

  constructor(type: string, init: FixtureEventInit = {}) {
    super(type, { composed: true, ...init });
    this.key = init.key ?? '';
    this.code = init.code ?? '';
    this.shiftKey = init.shiftKey ?? false;
    this.ctrlKey = init.ctrlKey ?? false;
    this.altKey = init.altKey ?? false;
    this.metaKey = init.metaKey ?? false;
    this.repeat = init.repeat ?? false;
    this.isComposing = init.isComposing ?? false;
  }
}

export class FixtureFocusEvent extends FixtureEvent {
  readonly relatedTarget: unknown;
  constructor(type: string, init: FixtureEventInit = {}) {
    super(type, { composed: true, ...init });
    this.relatedTarget = init.relatedTarget ?? null;
  }
}

export class FixtureInputEvent extends FixtureEvent {
  readonly data: string | null;
  readonly inputType: string;
  readonly isComposing: boolean;

  constructor(type: string, init: FixtureEventInit = {}) {
    super(type, { composed: true, ...init });
    this.data = init.data ?? null;
    this.inputType = init.inputType ?? 'insertText';
    this.isComposing = init.isComposing ?? false;
  }
}

type EventListenerFn = (event: FixtureEvent) => void;
type EventListenerOrObject = EventListenerFn | { handleEvent: EventListenerFn };

interface ListenerEntry {
  listener: EventListenerOrObject;
  capture: boolean;
  once: boolean;
  abortCleanup?: () => void;
}

export class FixtureEventTarget {
  private readonly listeners = new Map<string, ListenerEntry[]>();
  onclick: ((event: FixtureEvent) => unknown) | null = null;
  oninput: ((event: FixtureEvent) => unknown) | null = null;
  onchange: ((event: FixtureEvent) => unknown) | null = null;

  addEventListener(
    type: string,
    listener: EventListenerOrObject | null,
    options?: boolean | { capture?: boolean; once?: boolean; signal?: AbortSignal; passive?: boolean }
  ): void {
    if (!listener) return;
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const once = typeof options === 'object' ? Boolean(options?.once) : false;
    const signal = typeof options === 'object' ? options?.signal : undefined;
    if (signal?.aborted) return;

    let list = this.listeners.get(type);
    if (!list) {
      list = [];
      this.listeners.set(type, list);
    }
    if (list.some((item) => item.listener === listener && item.capture === capture)) {
      return;
    }

    const entry: ListenerEntry = { listener, capture, once };
    if (signal) {
      const onAbort = () => this.removeEventListener(type, listener, capture);
      signal.addEventListener('abort', onAbort, { once: true });
      entry.abortCleanup = () => signal.removeEventListener('abort', onAbort);
    }
    list.push(entry);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrObject | null,
    options?: boolean | { capture?: boolean }
  ): void {
    if (!listener) return;
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.listener === listener && item.capture === capture);
    if (idx >= 0) {
      const [removed] = list.splice(idx, 1);
      removed.abortCleanup?.();
    }
  }

  dispatchEvent(event: FixtureEvent): boolean {
    const path = this._buildEventPath(event.composed);
    event._setPath(path);
    event.target = this;

    // 1. Capture phase (top -> parent of target)
    event.eventPhase = 1;
    for (let i = path.length - 1; i >= 1; i -= 1) {
      if (event.propagationStopped) break;
      path[i]._invokeListeners(event, true);
    }

    // 2. Target phase
    if (!event.propagationStopped) {
      event.eventPhase = 2;
      this._invokeListeners(event, true);
      if (!event.immediatePropagationStopped) {
        this._invokePropertyHandler(event);
      }
      if (!event.immediatePropagationStopped) {
        this._invokeListeners(event, false);
      }
    }

    // 3. Bubble phase
    if (event.bubbles && !event.propagationStopped) {
      event.eventPhase = 3;
      for (let i = 1; i < path.length; i += 1) {
        if (event.propagationStopped) break;
        path[i]._invokePropertyHandler(event);
        if (!event.immediatePropagationStopped) {
          path[i]._invokeListeners(event, false);
        }
      }
    }

    event.currentTarget = null;
    event.eventPhase = 0;
    return !event.defaultPrevented;
  }

  /** @internal */
  protected _buildEventPath(_composed: boolean): FixtureEventTarget[] {
    return [this];
  }

  /** @internal */
  _invokePropertyHandler(event: FixtureEvent): void {
    const prop =
      event.type === 'click' ? this.onclick :
      event.type === 'input' ? this.oninput :
      event.type === 'change' ? this.onchange :
      null;
    if (typeof prop === 'function') {
      event.currentTarget = this;
      prop.call(this, event);
    }
  }

  /** @internal */
  _invokeListeners(event: FixtureEvent, capture: boolean): void {
    const list = this.listeners.get(event.type);
    if (!list || list.length === 0) return;
    event.currentTarget = this;
    const snapshot = [...list];
    for (const entry of snapshot) {
      if (event.immediatePropagationStopped) break;
      if (entry.capture !== capture) continue;
      if (!list.includes(entry)) continue;
      if (entry.once) {
        this.removeEventListener(event.type, entry.listener, entry.capture);
      }
      if (typeof entry.listener === 'function') {
        entry.listener.call(this, event);
      } else {
        entry.listener.handleEvent(event);
      }
    }
  }
}

export class FixtureNode extends FixtureEventTarget {
  parentNode: FixtureNode | null = null;
  readonly childNodes: FixtureNode[] = [];
  ownerDocument: FixtureDocument | null = null;

  get parentElement(): FixtureElement | null {
    return this.parentNode instanceof FixtureElement ? this.parentNode : null;
  }

  get firstChild(): FixtureNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): FixtureNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): FixtureNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  get previousSibling(): FixtureNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join('');
  }

  set textContent(value: string) {
    for (const child of this.childNodes) {
      child.parentNode = null;
    }
    this.childNodes.length = 0;
    if (value) {
      const text = new FixtureText(String(value));
      text.ownerDocument = this.ownerDocument;
      text.parentNode = this;
      this.childNodes.push(text);
    }
  }

  get isConnected(): boolean {
    let cur: FixtureNode | null = this;
    while (cur) {
      if (cur instanceof FixtureDocument) return true;
      if (cur.ownerDocument && cur === cur.ownerDocument.documentElement) return true;
      if (cur instanceof FixtureShadowRoot) {
        cur = cur.host;
      } else {
        cur = cur.parentNode;
      }
    }
    return false;
  }

  getRootNode(options?: { composed?: boolean }): FixtureNode {
    let cur: FixtureNode = this;
    while (true) {
      if (options?.composed && cur instanceof FixtureShadowRoot) {
        cur = cur.host;
        continue;
      }
      if (cur.parentNode) {
        cur = cur.parentNode;
        continue;
      }
      if (cur.ownerDocument && cur === cur.ownerDocument.documentElement) {
        return cur.ownerDocument;
      }
      return cur;
    }
  }

  contains(other: FixtureNode | null | undefined): boolean {
    if (!other) return false;
    let cur: FixtureNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  appendChild<T extends FixtureNode>(child: T): T {
    return this.insertBefore(child, null);
  }

  insertBefore<T extends FixtureNode>(child: T, reference: FixtureNode | null): T {
    assert.ok(!reference || reference.parentNode === this, 'Reference node is not a child of this parent');
    if (child === reference) return child;

    if (child instanceof FixtureDocumentFragment && !(child instanceof FixtureShadowRoot)) {
      const nodes = [...child.childNodes];
      child.childNodes.length = 0;
      for (const item of nodes) {
        item.parentNode = null;
        this.insertBefore(item, reference);
      }
      return child;
    }

    if (child.parentNode) {
      const prevIdx = child.parentNode.childNodes.indexOf(child);
      if (prevIdx >= 0) child.parentNode.childNodes.splice(prevIdx, 1);
    }

    const index = reference ? this.childNodes.indexOf(reference) : this.childNodes.length;
    this.childNodes.splice(index, 0, child);
    child.parentNode = this;
    if (this.ownerDocument) {
      propagateOwnerDocument(child, this.ownerDocument);
    }
    return child;
  }

  removeChild<T extends FixtureNode>(child: T): T {
    assert.equal(child.parentNode, this, 'Node to remove is not a child of this parent');
    child.remove();
    return child;
  }

  remove(): void {
    if (!this.parentNode) return;
    const index = this.parentNode.childNodes.indexOf(this);
    if (index >= 0) this.parentNode.childNodes.splice(index, 1);
    this.parentNode = null;
  }

  replaceWith(...nodes: (FixtureNode | string)[]): void {
    const parent = this.parentNode;
    if (!parent) return;
    const next = this.nextSibling;
    this.remove();
    for (const item of nodes) {
      const node = typeof item === 'string' ? new FixtureText(item) : item;
      parent.insertBefore(node, next);
    }
  }

  protected override _buildEventPath(composed: boolean): FixtureEventTarget[] {
    const path: FixtureEventTarget[] = [];
    let cur: FixtureNode | null = this;
    while (cur) {
      path.push(cur);
      if (cur.parentNode) {
        cur = cur.parentNode;
      } else if (cur instanceof FixtureShadowRoot) {
        if (!composed) break;
        cur = cur.host;
      } else if (cur.ownerDocument && cur === cur.ownerDocument.documentElement) {
        path.push(cur.ownerDocument);
        if (cur.ownerDocument.defaultView) {
          path.push(cur.ownerDocument.defaultView);
        }
        break;
      } else if (cur instanceof FixtureDocument) {
        if (cur.defaultView) path.push(cur.defaultView);
        break;
      } else {
        break;
      }
    }
    return path;
  }
}

function propagateOwnerDocument(node: FixtureNode, doc: FixtureDocument): void {
  node.ownerDocument = doc;
  for (const child of node.childNodes) {
    propagateOwnerDocument(child, doc);
  }
  if (node instanceof FixtureElement && node.shadowRoot) {
    propagateOwnerDocument(node.shadowRoot, doc);
  }
}

export class FixtureText extends FixtureNode {
  data: string;
  constructor(data = '') {
    super();
    this.data = data;
  }

  override get textContent(): string {
    return this.data;
  }

  override set textContent(value: string) {
    this.data = String(value);
  }
}

export interface FixtureStyle extends Record<string, unknown> {
  setProperty(name: string, value: string): void;
  getPropertyValue(name: string): string;
  removeProperty(name: string): string;
}

function createStyleProxy(initialCss = ''): FixtureStyle {
  const store = new Map<string, string>();
  if (initialCss) {
    for (const decl of initialCss.split(';')) {
      const colon = decl.indexOf(':');
      if (colon <= 0) continue;
      const key = decl.slice(0, colon).trim();
      const val = decl.slice(colon + 1).trim();
      if (key) store.set(camelToKebab(key), val);
    }
  }

  const methods = {
    setProperty(name: string, value: string) {
      const key = camelToKebab(name);
      if (value === '' || value == null) store.delete(key);
      else store.set(key, String(value));
    },
    getPropertyValue(name: string): string {
      return store.get(camelToKebab(name)) ?? '';
    },
    removeProperty(name: string): string {
      const key = camelToKebab(name);
      const prev = store.get(key) ?? '';
      store.delete(key);
      return prev;
    }
  };

  return new Proxy(methods as unknown as FixtureStyle, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol' || prop in target) {
        return Reflect.get(target, prop, receiver);
      }
      return store.get(camelToKebab(prop)) ?? '';
    },
    set(target, prop, value) {
      if (typeof prop === 'symbol' || prop in target) {
        return Reflect.set(target, prop, value);
      }
      const key = camelToKebab(prop);
      if (value === '' || value == null) store.delete(key);
      else store.set(key, String(value));
      return true;
    }
  });
}

export interface BoundingRectInit {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  right?: number;
  bottom?: number;
}

export class FixtureDocumentFragment extends FixtureNode {
  get children(): FixtureElement[] {
    return this.childNodes.filter((node): node is FixtureElement => node instanceof FixtureElement);
  }

  get firstElementChild(): FixtureElement | null {
    return this.children[0] ?? null;
  }

  get lastElementChild(): FixtureElement | null {
    const list = this.children;
    return list[list.length - 1] ?? null;
  }

  get innerHTML(): string {
    return serializeChildren(this.childNodes);
  }

  set innerHTML(markup: string) {
    this.replaceChildren();
    if (!markup) return;
    const nodes = parseHtmlFragment(markup, this.ownerDocument);
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  replaceChildren(...nodes: (FixtureNode | string)[]): void {
    for (const child of this.childNodes) {
      child.parentNode = null;
    }
    this.childNodes.length = 0;
    this.append(...nodes);
  }

  prepend(...nodes: (FixtureNode | string)[]): void {
    const ref = this.firstChild;
    for (const item of nodes) {
      const node = typeof item === 'string' ? new FixtureText(item) : item;
      this.insertBefore(node, ref);
    }
  }

  append(...nodes: (FixtureNode | string)[]): void {
    for (const item of nodes) {
      const node = typeof item === 'string' ? new FixtureText(item) : item;
      this.appendChild(node);
    }
  }

  querySelector<E extends FixtureElement = FixtureElement>(selector: string): E | null {
    return (this.querySelectorAll(selector)[0] as E | undefined) ?? null;
  }

  querySelectorAll<E extends FixtureElement = FixtureElement>(selector: string): E[] {
    return collectMatchingDescendants<E>(this, this, selector);
  }
}

export class FixtureShadowRoot extends FixtureDocumentFragment {
  readonly host: FixtureElement;
  readonly mode: 'open' | 'closed';
  activeElement: FixtureElement | null = null;

  constructor(host: FixtureElement, mode: 'open' | 'closed' = 'open') {
    super();
    this.host = host;
    this.mode = mode;
    this.ownerDocument = host.ownerDocument;
  }

  getElementById(id: string): FixtureElement | null {
    return this.querySelector(`#${cssEscape(id)}`);
  }
}

export class FixtureElement extends FixtureNode {
  readonly tagName: string;
  readonly style: FixtureStyle;
  readonly dataset: Record<string, string>;
  shadowRoot: FixtureShadowRoot | null = null;
  scrollTop = 0;
  offsetParent: FixtureElement | null = null;
  recordedAnimations: { keyframes: unknown; options: unknown }[] = [];

  protected readonly attributes: Record<string, string> = {};
  private customRect: BoundingRectInit | null = null;

  constructor(
    tagName: string,
    attributes: Record<string, string> = {},
    text = ''
  ) {
    super();
    this.tagName = tagName.toUpperCase();
    for (const [name, value] of Object.entries(attributes)) {
      this.attributes[name] = value;
    }
    this.style = createStyleProxy(this.attributes.style ?? '');
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_, prop) => {
        if (typeof prop !== 'string') return undefined;
        return this.attributes[camelToDataAttr(prop)];
      },
      set: (_, prop, value) => {
        if (typeof prop !== 'string') return false;
        this.attributes[camelToDataAttr(prop)] = String(value);
        return true;
      },
      deleteProperty: (_, prop) => {
        if (typeof prop !== 'string') return false;
        delete this.attributes[camelToDataAttr(prop)];
        return true;
      },
      has: (_, prop) => {
        if (typeof prop !== 'string') return false;
        return Object.prototype.hasOwnProperty.call(this.attributes, camelToDataAttr(prop));
      },
      ownKeys: () =>
        Object.keys(this.attributes)
          .filter((key) => key.startsWith('data-') && key.length > 5)
          .map(dataAttrToCamel),
      getOwnPropertyDescriptor: (_, prop) => {
        if (typeof prop !== 'string') return undefined;
        const attrName = camelToDataAttr(prop);
        if (!Object.prototype.hasOwnProperty.call(this.attributes, attrName)) return undefined;
        return { configurable: true, enumerable: true, writable: true, value: this.attributes[attrName] };
      }
    });
    if (text !== '') {
      this.appendChild(new FixtureText(text));
    }
  }

  get children(): FixtureElement[] {
    return this.childNodes.filter((node): node is FixtureElement => node instanceof FixtureElement);
  }

  get firstElementChild(): FixtureElement | null {
    return this.children[0] ?? null;
  }

  get lastElementChild(): FixtureElement | null {
    const list = this.children;
    return list[list.length - 1] ?? null;
  }

  get previousElementSibling(): FixtureElement | null {
    const siblings = this.parentNode instanceof FixtureElement || this.parentNode instanceof FixtureDocumentFragment
      ? this.parentNode.children
      : null;
    if (!siblings) return null;
    const idx = siblings.indexOf(this);
    return idx > 0 ? (siblings[idx - 1] ?? null) : null;
  }

  get nextElementSibling(): FixtureElement | null {
    const siblings = this.parentNode instanceof FixtureElement || this.parentNode instanceof FixtureDocumentFragment
      ? this.parentNode.children
      : null;
    if (!siblings) return null;
    const idx = siblings.indexOf(this);
    return idx >= 0 ? (siblings[idx + 1] ?? null) : null;
  }

  get id(): string {
    return this.getAttribute('id') ?? '';
  }

  set id(value: string) {
    this.setAttribute('id', value);
  }

  get lang(): string {
    return this.getAttribute('lang') ?? '';
  }

  set lang(value: string) {
    this.setAttribute('lang', value);
  }

  get title(): string {
    return this.getAttribute('title') ?? '';
  }

  set title(value: string) {
    this.setAttribute('title', value);
  }

  get tabIndex(): number {
    const raw = this.getAttribute('tabindex');
    if (raw === null) return -1;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : -1;
  }

  set tabIndex(value: number) {
    this.setAttribute('tabindex', String(value));
  }

  get hidden(): boolean {
    return this.hasAttribute('hidden');
  }

  set hidden(value: boolean) {
    this.toggleAttribute('hidden', Boolean(value));
  }

  get inert(): boolean {
    return this.hasAttribute('inert');
  }

  set inert(value: boolean) {
    this.toggleAttribute('inert', Boolean(value));
  }

  get className(): string {
    return this.getAttribute('class') ?? '';
  }

  set className(value: string) {
    if (value) this.setAttribute('class', value);
    else this.removeAttribute('class');
  }

  get innerHTML(): string {
    return serializeChildren(this.childNodes);
  }

  set innerHTML(markup: string) {
    this.replaceChildren();
    if (!markup) return;
    const nodes = parseHtmlFragment(markup, this.ownerDocument);
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  hasAttribute(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.attributes, name);
  }

  getAttribute(name: string): string | null {
    return this.hasAttribute(name) ? this.attributes[name] : null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
  }

  toggleAttribute(name: string, force?: boolean): boolean {
    const exists = this.hasAttribute(name);
    const shouldHave = force ?? !exists;
    if (shouldHave && !exists) this.setAttribute(name, '');
    else if (!shouldHave && exists) this.removeAttribute(name);
    return shouldHave;
  }

  attachShadow(init: { mode?: 'open' | 'closed' } = {}): FixtureShadowRoot {
    const root = new FixtureShadowRoot(this, init.mode ?? 'open');
    this.shadowRoot = root;
    return root;
  }

  get classList() {
    const getClasses = () => (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    const setClasses = (classes: string[]) => {
      if (classes.length) this.setAttribute('class', classes.join(' '));
      else this.removeAttribute('class');
    };
    return {
      contains: (name: string) => getClasses().includes(name),
      add: (...names: string[]) => {
        const classes = getClasses();
        for (const name of names) {
          if (name && !classes.includes(name)) classes.push(name);
        }
        setClasses(classes);
      },
      remove: (...names: string[]) => {
        const removeSet = new Set(names);
        setClasses(getClasses().filter((item) => !removeSet.has(item)));
      },
      toggle: (name: string, force?: boolean) => {
        const classes = getClasses();
        const exists = classes.includes(name);
        const shouldHave = force ?? !exists;
        if (shouldHave && !exists) setClasses([...classes, name]);
        else if (!shouldHave && exists) setClasses(classes.filter((item) => item !== name));
        return shouldHave;
      },
      [Symbol.iterator]: function* () {
        yield* getClasses();
      }
    };
  }

  replaceChildren(...nodes: (FixtureNode | string)[]): void {
    for (const child of this.childNodes) {
      child.parentNode = null;
    }
    this.childNodes.length = 0;
    this.append(...nodes);
  }

  prepend(...nodes: (FixtureNode | string)[]): void {
    const ref = this.firstChild;
    for (const item of nodes) {
      const node = typeof item === 'string' ? new FixtureText(item) : item;
      this.insertBefore(node, ref);
    }
  }

  append(...nodes: (FixtureNode | string)[]): void {
    for (const item of nodes) {
      const node = typeof item === 'string' ? new FixtureText(item) : item;
      this.appendChild(node);
    }
  }

  matches(selectors: string): boolean {
    return matchesSelectorList(this, selectors);
  }

  closest<E extends FixtureElement = FixtureElement>(selector: string): E | null {
    return this.matches(selector) ? (this as unknown as E) : (this.parentElement?.closest<E>(selector) ?? null);
  }

  querySelector<E extends FixtureElement = FixtureElement>(selector: string): E | null {
    return (this.querySelectorAll(selector)[0] as E | undefined) ?? null;
  }

  querySelectorAll<E extends FixtureElement = FixtureElement>(selector: string): E[] {
    return collectMatchingDescendants<E>(this, this, selector);
  }

  focus(_options?: { preventScroll?: boolean }): void {
    if (this.isDisabledControl()) return;
    const root = this.getRootNode();
    if (root instanceof FixtureShadowRoot) {
      root.activeElement = this;
      if (this.ownerDocument) {
        this.ownerDocument.activeElement = root.host;
      }
    } else if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  blur(): void {
    const root = this.getRootNode();
    if (root instanceof FixtureShadowRoot && root.activeElement === this) {
      root.activeElement = null;
    }
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  click(): void {
    if (this.isDisabledControl()) return;
    if (this instanceof FixtureInputElement) {
      this._handleInputClick();
      return;
    }
    const event = new FixtureMouseEvent('click', {
      bubbles: true,
      cancelable: true,
      composed: true,
      detail: 1,
      button: 0
    });
    const notCancelled = this.dispatchEvent(event);
    if (notCancelled && this.tagName === 'LABEL') {
      const nestedInput = this.querySelector<FixtureInputElement>('input');
      nestedInput?.click();
    }
  }

  animate(keyframes: unknown, options?: unknown) {
    this.recordedAnimations.push({ keyframes, options });
    return {
      cancel() {},
      finish() {},
      onfinish: null as (() => void) | null
    };
  }

  setBoundingClientRect(rect: BoundingRectInit): void {
    this.customRect = rect;
  }

  get offsetWidth(): number {
    return this.getBoundingClientRect().width;
  }

  get offsetHeight(): number {
    return this.getBoundingClientRect().height;
  }

  get clientWidth(): number {
    return this.getBoundingClientRect().width;
  }

  get clientHeight(): number {
    return this.getBoundingClientRect().height;
  }

  get scrollHeight(): number {
    return this.getBoundingClientRect().height;
  }

  scrollIntoView(_options?: unknown): void {}

  getBoundingClientRect() {
    if (this.hidden || this.style.getPropertyValue('display') === 'none') {
      return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
    }
    const left = this.customRect?.left ?? 0;
    const top = this.customRect?.top ?? 0;
    const width = this.customRect?.width ?? 240;
    const height = this.customRect?.height ?? 32;
    const right = this.customRect?.right ?? left + width;
    const bottom = this.customRect?.bottom ?? top + height;
    return { left, top, right, bottom, width, height, x: left, y: top };
  }

  getClientRects() {
    const rect = this.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0 ? [rect] : [];
  }

  isFormControl(): boolean {
    const tag = this.tagName;
    return tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
  }

  isDisabledControl(): boolean {
    return this.isFormControl() && this.hasAttribute('disabled');
  }
}

export class FixtureHTMLElement extends FixtureElement {}

export class FixtureSVGElement extends FixtureElement {}

export class FixtureAnchorElement extends FixtureHTMLElement {
  constructor(attributes: Record<string, string> = {}, text = '') {
    super('a', attributes, text);
  }

  get href(): string {
    const raw = this.getAttribute('href');
    if (raw === null) return '';
    const base = this.ownerDocument?.defaultView?.location.origin ?? DEFAULT_GEMINI_ORIGIN;
    try {
      return new URL(raw, base).href;
    } catch {
      return raw;
    }
  }

  set href(value: string) {
    this.setAttribute('href', value);
  }
}

export class FixtureButtonElement extends FixtureHTMLElement {
  constructor(attributes: Record<string, string> = {}, text = '') {
    super('button', attributes, text);
  }

  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }

  set disabled(value: boolean) {
    this.toggleAttribute('disabled', Boolean(value));
  }

  get type(): string {
    return this.getAttribute('type') ?? 'submit';
  }

  set type(value: string) {
    this.setAttribute('type', value);
  }
}

export class FixtureInputElement extends FixtureHTMLElement {
  checked: boolean;
  value: string;
  selectionStart = 0;
  selectionEnd = 0;

  constructor(attributes: Record<string, string> = {}, text = '') {
    super('input', attributes, text);
    this.checked = Object.prototype.hasOwnProperty.call(attributes, 'checked');
    this.value = attributes.value ?? '';
  }

  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }

  set disabled(value: boolean) {
    this.toggleAttribute('disabled', Boolean(value));
  }

  get type(): string {
    return (this.getAttribute('type') ?? 'text').toLowerCase();
  }

  set type(value: string) {
    this.setAttribute('type', value);
  }

  get name(): string {
    return this.getAttribute('name') ?? '';
  }

  set name(value: string) {
    this.setAttribute('name', value);
  }

  get placeholder(): string {
    return this.getAttribute('placeholder') ?? '';
  }

  set placeholder(value: string) {
    this.setAttribute('placeholder', value);
  }

  select(): void {
    this.selectionStart = 0;
    this.selectionEnd = this.value.length;
  }

  /** @internal */
  _handleInputClick(): void {
    const inputType = this.type;
    let changed = false;
    if (inputType === 'radio') {
      if (!this.checked) {
        const root = this.getRootNode();
        if (this.name && (root instanceof FixtureDocumentFragment || root instanceof FixtureDocument || root instanceof FixtureElement)) {
          const peers = root.querySelectorAll<FixtureInputElement>('input[type="radio"]');
          for (const peer of peers) {
            if (peer !== this && peer.name === this.name) {
              peer.checked = false;
            }
          }
        }
        this.checked = true;
        changed = true;
      }
    } else if (inputType === 'checkbox') {
      this.checked = !this.checked;
      changed = true;
    }

    const clickEvent = new FixtureMouseEvent('click', {
      bubbles: true,
      cancelable: true,
      composed: true,
      detail: 1,
      button: 0
    });
    this.dispatchEvent(clickEvent);
    if (changed && !clickEvent.defaultPrevented) {
      this.dispatchEvent(new FixtureEvent('change', { bubbles: true, composed: true }));
    }
  }
}

export class FixtureTextAreaElement extends FixtureHTMLElement {
  value: string;
  selectionStart = 0;
  selectionEnd = 0;

  constructor(attributes: Record<string, string> = {}, text = '') {
    super('textarea', attributes, '');
    this.value = text || attributes.value || '';
  }

  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }

  set disabled(value: boolean) {
    this.toggleAttribute('disabled', Boolean(value));
  }
}

export class FixtureTemplateElement extends FixtureHTMLElement {
  readonly content: FixtureDocumentFragment;

  constructor(attributes: Record<string, string> = {}) {
    super('template', attributes, '');
    this.content = new FixtureDocumentFragment();
  }

  override get innerHTML(): string {
    return this.content.innerHTML;
  }

  override set innerHTML(markup: string) {
    this.content.ownerDocument = this.ownerDocument;
    this.content.innerHTML = markup;
  }
}

export function createTypedElement(
  tagName: string,
  attributes: Record<string, string> = {},
  text = '',
  ownerDocument: FixtureDocument | null = null
): FixtureElement {
  const lower = tagName.toLowerCase();
  let el: FixtureElement;
  if (lower === 'a') el = new FixtureAnchorElement(attributes, text);
  else if (lower === 'button') el = new FixtureButtonElement(attributes, text);
  else if (lower === 'input') el = new FixtureInputElement(attributes, text);
  else if (lower === 'textarea') el = new FixtureTextAreaElement(attributes, text);
  else if (lower === 'template') el = new FixtureTemplateElement(attributes);
  else if (SVG_TAGS.has(lower)) el = new FixtureSVGElement(lower, attributes, text);
  else el = new FixtureHTMLElement(lower, attributes, text);

  if (ownerDocument) {
    propagateOwnerDocument(el, ownerDocument);
  }
  return el;
}

export class FixtureDocument extends FixtureNode {
  readonly documentElement: FixtureHTMLElement;
  readonly head: FixtureHTMLElement;
  readonly body: FixtureHTMLElement;
  activeElement: FixtureElement | null = null;
  defaultView: FixtureWindow | null = null;

  constructor(lang = 'en') {
    super();
    this.ownerDocument = this;
    this.documentElement = new FixtureHTMLElement('html', { lang });
    this.documentElement.ownerDocument = this;
    this.appendChild(this.documentElement);

    this.head = new FixtureHTMLElement('head');
    this.documentElement.appendChild(this.head);

    this.body = new FixtureHTMLElement('body');
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FixtureElement {
    return createTypedElement(tag, {}, '', this);
  }

  createElementNS(_ns: string | null, tag: string): FixtureElement {
    return createTypedElement(tag, {}, '', this);
  }

  createTextNode(data: string): FixtureText {
    const node = new FixtureText(data);
    node.ownerDocument = this;
    return node;
  }

  createDocumentFragment(): FixtureDocumentFragment {
    const frag = new FixtureDocumentFragment();
    frag.ownerDocument = this;
    return frag;
  }

  getElementById(id: string): FixtureElement | null {
    return this.documentElement.querySelector(`#${cssEscape(id)}`);
  }

  querySelector<E extends FixtureElement = FixtureElement>(selector: string): E | null {
    return this.documentElement.querySelector<E>(selector);
  }

  querySelectorAll<E extends FixtureElement = FixtureElement>(selector: string): E[] {
    return this.documentElement.querySelectorAll<E>(selector);
  }
}

export interface FakeMediaQueryList {
  media: string;
  matches: boolean;
  setMatches: (next: boolean) => void;
  addEventListener: (type: string, cb: () => void) => void;
  removeEventListener: (type: string, cb: () => void) => void;
  addListener: (cb: () => void) => void;
  removeListener: (cb: () => void) => void;
}

export class FixtureWindow extends FixtureEventTarget {
  readonly document: FixtureDocument;
  innerWidth = 1280;
  innerHeight = 900;
  readonly location: {
    origin: string;
    href: string;
    pathname: string;
    search: string;
    hash: string;
    assign: (url: string) => void;
  };

  private readonly mediaQueries = new Map<string, FakeMediaQueryList>();
  private readonly activeTimeouts = new Set<ReturnType<typeof globalThis.setTimeout>>();
  private readonly activeIntervals = new Set<ReturnType<typeof globalThis.setInterval>>();

  constructor(doc: FixtureDocument, initialUrl = `${DEFAULT_GEMINI_ORIGIN}/app`) {
    super();
    this.document = doc;
    doc.defaultView = this;

    let currentUrl = new URL(initialUrl);
    const updateUrl = (nextUrl: string) => {
      currentUrl = new URL(nextUrl, currentUrl.origin);
    };

    this.location = {
      get origin() { return currentUrl.origin; },
      set origin(val: string) { currentUrl = new URL(currentUrl.pathname + currentUrl.search + currentUrl.hash, val); },
      get href() { return currentUrl.href; },
      set href(val: string) { updateUrl(val); },
      get pathname() { return currentUrl.pathname; },
      get search() { return currentUrl.search; },
      get hash() { return currentUrl.hash; },
      assign: (url: string) => {
        updateUrl(url);
      }
    };
  }

  setTimeout = (handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]): number => {
    const handle = globalThis.setTimeout(() => {
      this.activeTimeouts.delete(handle);
      handler(...args);
    }, timeout);
    this.activeTimeouts.add(handle);
    return handle as unknown as number;
  };

  clearTimeout = (handle?: number): void => {
    if (handle === undefined || handle === null) return;
    const ref = handle as unknown as ReturnType<typeof globalThis.setTimeout>;
    this.activeTimeouts.delete(ref);
    globalThis.clearTimeout(ref);
  };

  setInterval = (handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]): number => {
    const handle = globalThis.setInterval(() => {
      handler(...args);
    }, timeout);
    this.activeIntervals.add(handle);
    return handle as unknown as number;
  };

  clearInterval = (handle?: number): void => {
    if (handle === undefined || handle === null) return;
    const ref = handle as unknown as ReturnType<typeof globalThis.setInterval>;
    this.activeIntervals.delete(ref);
    globalThis.clearInterval(ref);
  };

  requestAnimationFrame = (callback: (time: number) => void): number =>
    this.setTimeout(() => callback(performance.now()), 16);

  cancelAnimationFrame = (handle: number): void => {
    this.clearTimeout(handle);
  };

  clearAllTimers(): void {
    for (const handle of this.activeTimeouts) globalThis.clearTimeout(handle);
    this.activeTimeouts.clear();
    for (const handle of this.activeIntervals) globalThis.clearInterval(handle);
    this.activeIntervals.clear();
  }

  matchMedia = (query: string): FakeMediaQueryList => {
    let mql = this.mediaQueries.get(query);
    if (!mql) {
      const listeners = new Set<() => void>();
      mql = {
        media: query,
        matches: false,
        setMatches(next: boolean) {
          if (this.matches === next) return;
          this.matches = next;
          for (const fn of [...listeners]) fn();
        },
        addEventListener(_type: string, cb: () => void) { listeners.add(cb); },
        removeEventListener(_type: string, cb: () => void) { listeners.delete(cb); },
        addListener(cb: () => void) { listeners.add(cb); },
        removeListener(cb: () => void) { listeners.delete(cb); }
      };
      this.mediaQueries.set(query, mql);
    }
    return mql;
  };

  getSelection = () => null;

  getComputedStyle = (element: FixtureElement) =>
    new Proxy(element.style, {
      get(target, prop, receiver) {
        if (prop === 'transitionDuration') {
          return target.getPropertyValue('transition-duration') || '0ms';
        }
        if (prop === 'transform') {
          return target.getPropertyValue('transform') || 'none';
        }
        if (prop === 'display') {
          return target.getPropertyValue('display') || (element.hidden ? 'none' : 'block');
        }
        return Reflect.get(target, prop, receiver);
      }
    });
}

export interface FakeMutationRecord {
  type: 'attributes' | 'childList' | 'characterData';
  target: FixtureNode;
  attributeName?: string | null;
  oldValue?: string | null;
  addedNodes?: FixtureNode[];
  removedNodes?: FixtureNode[];
}

export class FakeMutationObserver {
  static readonly instances = new Set<FakeMutationObserver>();

  readonly observed: { target: FixtureNode; options?: MutationObserverInit }[] = [];
  private readonly callback: (records: FakeMutationRecord[], observer: FakeMutationObserver) => void;
  private queued: FakeMutationRecord[] = [];

  constructor(callback: (records: FakeMutationRecord[], observer: FakeMutationObserver) => void) {
    this.callback = callback;
    FakeMutationObserver.instances.add(this);
  }

  observe(target: FixtureNode, options?: MutationObserverInit): void {
    this.observed.push({ target, options });
  }

  disconnect(): void {
    this.observed.length = 0;
    this.queued.length = 0;
    FakeMutationObserver.instances.delete(this);
  }

  takeRecords(): FakeMutationRecord[] {
    const records = [...this.queued];
    this.queued.length = 0;
    return records;
  }

  trigger(records: FakeMutationRecord[]): void {
    const normalized = records.map((rec) => ({
      attributeName: null,
      oldValue: null,
      addedNodes: [],
      removedNodes: [],
      ...rec
    }));
    this.callback(normalized, this);
  }

  static flush(records: FakeMutationRecord[]): void {
    for (const observer of [...FakeMutationObserver.instances]) {
      const matching = records.filter((rec) =>
        observer.observed.some(({ target, options }) => {
          const inScope = target === rec.target || (Boolean(options?.subtree) && target.contains(rec.target));
          if (!inScope) return false;
          if (rec.type === 'attributes') {
            if (options?.attributes === false) return false;
            if (options?.attributeFilter && rec.attributeName && !options.attributeFilter.includes(rec.attributeName)) {
              return false;
            }
          }
          return true;
        })
      );
      if (matching.length > 0) {
        observer.trigger(matching);
      }
    }
  }

  static resetAll(): void {
    FakeMutationObserver.instances.clear();
  }
}

export class FakeResizeObserver {
  static readonly instances = new Set<FakeResizeObserver>();

  readonly targets = new Set<FixtureElement>();
  private readonly callback: (entries: { target: FixtureElement }[], observer: FakeResizeObserver) => void;

  constructor(callback: (entries: { target: FixtureElement }[], observer: FakeResizeObserver) => void) {
    this.callback = callback;
    FakeResizeObserver.instances.add(this);
  }

  observe(target: FixtureElement): void {
    this.targets.add(target);
  }

  unobserve(target: FixtureElement): void {
    this.targets.delete(target);
  }

  disconnect(): void {
    this.targets.clear();
    FakeResizeObserver.instances.delete(this);
  }

  trigger(target?: FixtureElement): void {
    const entries = target
      ? (this.targets.has(target) ? [{ target }] : [])
      : [...this.targets].map((item) => ({ target: item }));
    if (entries.length > 0) {
      this.callback(entries, this);
    }
  }

  static flush(target?: FixtureElement): void {
    for (const observer of [...FakeResizeObserver.instances]) {
      observer.trigger(target);
    }
  }

  static resetAll(): void {
    FakeResizeObserver.instances.clear();
  }
}

// ---------------------------------------------------------------------------
// HTML Fragment Parser & Serializer
// ---------------------------------------------------------------------------

function parseAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrSource)) !== null) {
    const name = match[1];
    const rawValue = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeHtmlEntities(rawValue);
  }
  return attrs;
}

export function parseHtmlFragment(markup: string, ownerDocument: FixtureDocument | null): FixtureNode[] {
  const root = new FixtureDocumentFragment();
  root.ownerDocument = ownerDocument;
  const stack: (FixtureDocumentFragment | FixtureElement)[] = [root];

  const tokenRegex =
    /<!--[\s\S]*?-->|<(style|script|textarea)\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/\1\s*>|<\/([A-Za-z][A-Za-z0-9:-]*)\s*>|<([A-Za-z][A-Za-z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/gi;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  const pushText = (raw: string) => {
    if (!raw) return;
    const text = new FixtureText(decodeHtmlEntities(raw));
    text.ownerDocument = ownerDocument;
    stack[stack.length - 1].appendChild(text);
  };

  while ((match = tokenRegex.exec(markup)) !== null) {
    if (match.index > lastIndex) {
      pushText(markup.slice(lastIndex, match.index));
    }
    lastIndex = tokenRegex.lastIndex;

    const full = match[0];
    if (full.startsWith('<!--')) {
      continue;
    }

    if (match[1]) {
      // Raw text tag: style, script, textarea
      const rawTag = match[1].toLowerCase();
      const attrs = parseAttributes(match[2] ?? '');
      const bodyText = rawTag === 'textarea' ? decodeHtmlEntities(match[3] ?? '') : (match[3] ?? '');
      const el = createTypedElement(rawTag, attrs, bodyText, ownerDocument);
      stack[stack.length - 1].appendChild(el);
      continue;
    }

    if (match[4]) {
      // Closing tag
      const closeTag = match[4].toUpperCase();
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        const candidate = stack[i];
        if (candidate instanceof FixtureElement && candidate.tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    if (match[5]) {
      // Opening tag
      const openTag = match[5];
      const lowerTag = openTag.toLowerCase();
      const attrs = parseAttributes(match[6] ?? '');
      const selfClosing = match[7] === '/' || VOID_HTML_TAGS.has(lowerTag);
      const el = createTypedElement(openTag, attrs, '', ownerDocument);
      stack[stack.length - 1].appendChild(el);
      if (!selfClosing) {
        if (el instanceof FixtureTemplateElement) {
          el.content.ownerDocument = ownerDocument;
          stack.push(el.content);
        } else {
          stack.push(el);
        }
      }
    }
  }

  if (lastIndex < markup.length) {
    pushText(markup.slice(lastIndex));
  }

  return [...root.childNodes];
}

function serializeChildren(nodes: FixtureNode[]): string {
  return nodes
    .map((node) => {
      if (node instanceof FixtureText) return node.data;
      if (node instanceof FixtureElement) {
        const tag = node.tagName.toLowerCase();
        const attrs = Object.entries(
          (node as unknown as { attributes: Record<string, string> }).attributes
        )
          .map(([k, v]) => (v === '' ? k : `${k}="${v.replace(/"/g, '&quot;')}"`))
          .join(' ');
        const open = attrs ? `<${tag} ${attrs}>` : `<${tag}>`;
        if (VOID_HTML_TAGS.has(tag)) return open;
        return `${open}${node.innerHTML}</${tag}>`;
      }
      return '';
    })
    .join('');
}

// ---------------------------------------------------------------------------
// CSS Selector Engine
// ---------------------------------------------------------------------------

function splitSelectorList(selectors: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let quote: string | null = null;

  for (let i = 0; i < selectors.length; i += 1) {
    const ch = selectors[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === ',' && bracketDepth === 0 && parenDepth === 0) {
      const chunk = selectors.slice(start, i).trim();
      if (chunk) parts.push(chunk);
      start = i + 1;
    }
  }
  const tail = selectors.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

interface SelectorStep {
  compound: string;
  combinatorToNext: ' ' | '>' | null;
}

function tokenizeComplexSelector(selector: string): SelectorStep[] {
  const steps: SelectorStep[] = [];
  let buf = '';
  let bracketDepth = 0;
  let parenDepth = 0;
  let quote: string | null = null;
  let i = 0;

  while (i < selector.length) {
    const ch = selector[i];
    if (ch === '\\') {
      buf += selector.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (quote) {
      buf += ch;
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      buf += ch;
      i += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      buf += ch;
      i += 1;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      buf += ch;
      i += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      buf += ch;
      i += 1;
      continue;
    }

    if (bracketDepth === 0 && parenDepth === 0 && (ch === '>' || /\s/.test(ch))) {
      let combinator: ' ' | '>' = ch === '>' ? '>' : ' ';
      i += 1;
      while (i < selector.length && (selector[i] === '>' || /\s/.test(selector[i]))) {
        if (selector[i] === '>') combinator = '>';
        i += 1;
      }
      if (buf && i < selector.length) {
        steps.push({ compound: buf, combinatorToNext: combinator });
        buf = '';
      }
      continue;
    }

    buf += ch;
    i += 1;
  }

  if (buf) {
    steps.push({ compound: buf, combinatorToNext: null });
  }
  return steps;
}

function readIdent(source: string, start: number): { value: string; next: number } {
  let i = start;
  let raw = '';
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\' && i + 1 < source.length) {
      // Hex escape or single char escape
      const hexMatch = /^\\([0-9a-fA-F]{1,6}\s?)/.exec(source.slice(i));
      if (hexMatch) {
        raw += hexMatch[0];
        i += hexMatch[0].length;
      } else {
        raw += source.slice(i, i + 2);
        i += 2;
      }
      continue;
    }
    if (/[A-Za-z0-9_-]/.test(ch) || source.charCodeAt(i) >= 0x80) {
      raw += ch;
      i += 1;
      continue;
    }
    break;
  }
  return { value: unescapeCss(raw), next: i };
}

function matchesCompound(el: FixtureElement, compound: string, scopeNode?: FixtureNode | null): boolean {
  assert.ok(compound.length > 0, 'Empty compound selector');
  let i = 0;

  // Optional leading tag or *
  if (compound[0] === '*') {
    i = 1;
  } else if (compound[0] !== '#' && compound[0] !== '.' && compound[0] !== '[' && compound[0] !== ':') {
    const { value: tag, next } = readIdent(compound, 0);
    assert.ok(tag.length > 0, `Unsupported fixture selector ${compound}`);
    if (el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
    i = next;
  }

  while (i < compound.length) {
    const ch = compound[i];
    if (ch === '#') {
      const { value: id, next } = readIdent(compound, i + 1);
      assert.ok(id.length > 0, `Invalid id selector in ${compound}`);
      if (el.id !== id) return false;
      i = next;
    } else if (ch === '.') {
      const { value: cls, next } = readIdent(compound, i + 1);
      assert.ok(cls.length > 0, `Invalid class selector in ${compound}`);
      if (!el.classList.contains(cls)) return false;
      i = next;
    } else if (ch === '[') {
      let end = i + 1;
      let quote: string | null = null;
      while (end < compound.length) {
        const c = compound[end];
        if (c === '\\') {
          end += 2;
          continue;
        }
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === ']') {
          break;
        }
        end += 1;
      }
      assert.ok(end < compound.length && compound[end] === ']', `Unclosed attribute selector in ${compound}`);
      const inner = compound.slice(i + 1, end).trim();
      const attrMatch = /^([\w:-]+)(?:\s*([*^$~|]?=)\s*(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|([^\s\]]+))(?:\s+([iIsS]))?)?$/.exec(inner);
      assert.ok(attrMatch, `Unsupported attribute selector [${inner}]`);
      const [, attrName, op, dq, sq, uq, flag] = attrMatch;
      const actual = el.getAttribute(attrName);
      if (!op) {
        if (actual === null) return false;
      } else {
        if (actual === null) return false;
        const rawExpected = dq ?? sq ?? uq ?? '';
        const expected = unescapeCss(rawExpected);
        const ci = flag?.toLowerCase() === 'i';
        const lhs = ci ? actual.toLowerCase() : actual;
        const rhs = ci ? expected.toLowerCase() : expected;
        if (op === '=' && lhs !== rhs) return false;
        if (op === '*=' && (rhs === '' || !lhs.includes(rhs))) return false;
        if (op === '^=' && (rhs === '' || !lhs.startsWith(rhs))) return false;
        if (op === '$=' && (rhs === '' || !lhs.endsWith(rhs))) return false;
        if (op === '~=' && !lhs.split(/\s+/).filter(Boolean).includes(rhs)) return false;
        if (op === '|=' && lhs !== rhs && !lhs.startsWith(`${rhs}-`)) return false;
      }
      i = end + 1;
    } else if (ch === ':') {
      const { value: pseudo, next } = readIdent(compound, i + 1);
      assert.ok(pseudo.length > 0, `Invalid pseudo selector in ${compound}`);
      i = next;
      let arg = '';
      if (compound[i] === '(') {
        let depth = 1;
        let end = i + 1;
        let quote: string | null = null;
        while (end < compound.length && depth > 0) {
          const c = compound[end];
          if (c === '\\') {
            end += 2;
            continue;
          }
          if (quote) {
            if (c === quote) quote = null;
          } else if (c === '"' || c === "'") {
            quote = c;
          } else if (c === '(') {
            depth += 1;
          } else if (c === ')') {
            depth -= 1;
            if (depth === 0) break;
          }
          end += 1;
        }
        assert.ok(depth === 0, `Unclosed :${pseudo}() in ${compound}`);
        arg = compound.slice(i + 1, end).trim();
        i = end + 1;
      }

      if (pseudo === 'disabled') {
        if (!el.isDisabledControl()) return false;
      } else if (pseudo === 'enabled') {
        if (!el.isFormControl() || el.isDisabledControl()) return false;
      } else if (pseudo === 'checked') {
        if (!(el instanceof FixtureInputElement && el.checked)) return false;
      } else if (pseudo === 'focus' || pseudo === 'focus-visible') {
        const root = el.getRootNode() as { activeElement?: FixtureElement | null };
        if (root.activeElement !== el) return false;
      } else if (pseudo === 'scope') {
        if (el !== scopeNode) return false;
      } else if (pseudo === 'not') {
        if (matchesSelectorList(el, arg, scopeNode)) return false;
      } else if (pseudo === 'nth-child') {
        const siblings = el.parentElement?.children;
        const index = siblings ? siblings.indexOf(el) + 1 : 0;
        if (index !== Number(arg)) return false;
      } else {
        assert.fail(`Unsupported fixture pseudo-class :${pseudo}`);
      }
    } else {
      assert.fail(`Unsupported fixture selector syntax in ${compound}`);
    }
  }
  return true;
}

function matchesSteps(
  el: FixtureElement,
  steps: SelectorStep[],
  stepIdx: number,
  scopeNode?: FixtureNode | null
): boolean {
  if (!matchesCompound(el, steps[stepIdx].compound, scopeNode)) return false;
  if (stepIdx === 0) return true;
  const combinator = steps[stepIdx - 1].combinatorToNext;
  if (combinator === '>') {
    return el.parentElement !== null && matchesSteps(el.parentElement, steps, stepIdx - 1, scopeNode);
  }
  let ancestor = el.parentElement;
  while (ancestor) {
    if (matchesSteps(ancestor, steps, stepIdx - 1, scopeNode)) return true;
    ancestor = ancestor.parentElement;
  }
  return false;
}

export function matchesSelectorList(
  el: FixtureElement,
  selectors: string,
  scopeNode: FixtureNode | null = el
): boolean {
  const list = splitSelectorList(selectors);
  assert.ok(list.length > 0, `Empty selector "${selectors}"`);
  return list.some((branch) => {
    const steps = tokenizeComplexSelector(branch);
    return steps.length > 0 && matchesSteps(el, steps, steps.length - 1, scopeNode);
  });
}

function collectMatchingDescendants<E extends FixtureElement>(
  container: FixtureElement | FixtureDocumentFragment,
  scopeNode: FixtureNode,
  selector: string,
  out: E[] = []
): E[] {
  for (const child of container.children) {
    if (matchesSelectorList(child, selector, scopeNode)) out.push(child as E);
    collectMatchingDescendants<E>(child, scopeNode, selector, out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Global DOM Fixture Installer & Helpers
// ---------------------------------------------------------------------------

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
let activeFixtureWindow: FixtureWindow | null = null;

export interface CreateDomFixtureOptions {
  lang?: string;
  url?: string;
  reducedMotion?: boolean;
  darkSystemTheme?: boolean;
}

export function createDomFixture(options: CreateDomFixtureOptions = {}) {
  restoreDomGlobals();
  FakeMutationObserver.resetAll();
  FakeResizeObserver.resetAll();

  const lang = options.lang ?? 'en';
  const document = new FixtureDocument(lang);
  const window = new FixtureWindow(document, options.url ?? `${DEFAULT_GEMINI_ORIGIN}/app`);
  activeFixtureWindow = window;

  if (options.reducedMotion) {
    window.matchMedia('(prefers-reduced-motion: reduce)').matches = true;
  }
  if (options.darkSystemTheme) {
    window.matchMedia('(prefers-color-scheme: dark)').matches = true;
  }

  const globals: Record<string, unknown> = {
    document,
    window,
    location: window.location,
    navigator: { language: lang, languages: [lang] },
    getComputedStyle: window.getComputedStyle,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
    CSS: { escape: cssEscape },
    Node: FixtureNode,
    Element: FixtureElement,
    HTMLElement: FixtureHTMLElement,
    SVGElement: FixtureSVGElement,
    SVGSVGElement: FixtureSVGElement,
    HTMLAnchorElement: FixtureAnchorElement,
    HTMLButtonElement: FixtureButtonElement,
    HTMLInputElement: FixtureInputElement,
    HTMLTextAreaElement: FixtureTextAreaElement,
    HTMLTemplateElement: FixtureTemplateElement,
    Document: FixtureDocument,
    DocumentFragment: FixtureDocumentFragment,
    ShadowRoot: FixtureShadowRoot,
    Event: FixtureEvent,
    CustomEvent: FixtureCustomEvent,
    MouseEvent: FixtureMouseEvent,
    PointerEvent: FixturePointerEvent,
    KeyboardEvent: FixtureKeyboardEvent,
    FocusEvent: FixtureFocusEvent,
    InputEvent: FixtureInputEvent,
    MutationObserver: FakeMutationObserver,
    ResizeObserver: FakeResizeObserver
  };

  for (const [name, value] of Object.entries(globals)) {
    savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }

  return {
    document,
    window,
    body: document.body,
    cleanup: restoreDomGlobals
  };
}

export function restoreDomGlobals(): void {
  activeFixtureWindow?.clearAllTimers();
  activeFixtureWindow = null;
  FakeMutationObserver.resetAll();
  FakeResizeObserver.resetAll();
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  savedGlobals.clear();
}

export function addElement(
  parent: FixtureNode,
  tag: string,
  attributes: Record<string, string> = {},
  text = ''
): FixtureElement {
  const element = createTypedElement(tag, attributes, text, parent.ownerDocument);
  return parent.appendChild(element);
}
