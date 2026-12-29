import assert from 'node:assert/strict';
import test from 'node:test';

import {
  captureComposer,
  findComposer,
  findComposerRoot,
  findLexicalEditor,
  insertPrompt
} from '../src/content/prompts/composer';
import {
  disposePromptButton,
  injectPromptButton,
  isIgnoredControl,
  pickLeftSideFallbackAnchor
} from '../src/content/prompts/injector';
import {
  addElement,
  createDomFixture,
  FixtureElement,
  FixtureEvent,
  FixtureNode,
  FixtureText,
  FixtureTextAreaElement,
  restoreDomGlobals
} from './helpers/domFixture';

class FakeDataTransfer {
  private readonly store = new Map<string, string>();
  setData(type: string, value: string): void {
    this.store.set(type, value);
  }
  getData(type: string): string {
    return this.store.get(type) ?? '';
  }
}

class FakeClipboardEvent extends FixtureEvent {
  readonly clipboardData: FakeDataTransfer | null;
  constructor(type: string, init: { clipboardData?: FakeDataTransfer | null; bubbles?: boolean; cancelable?: boolean } = {}) {
    super(type, init);
    this.clipboardData = init.clipboardData ?? null;
  }
}

function collectTextNodes(root: FixtureNode): FixtureText[] {
  const out: FixtureText[] = [];
  const visit = (node: FixtureNode) => {
    if (node instanceof FixtureText) {
      out.push(node);
      return;
    }
    for (const child of node.childNodes) {
      visit(child);
    }
  };
  visit(root);
  return out;
}

class FakeRange {
  startContainer: FixtureNode;
  startOffset = 0;
  endContainer: FixtureNode;
  endOffset = 0;

  constructor(private readonly docRoot: FixtureNode) {
    this.startContainer = docRoot;
    this.endContainer = docRoot;
  }

  get commonAncestorContainer(): FixtureNode {
    const startChain = new Set<FixtureNode>();
    let cur: FixtureNode | null = this.startContainer;
    while (cur) {
      startChain.add(cur);
      cur = cur.parentNode;
    }
    cur = this.endContainer;
    while (cur) {
      if (startChain.has(cur)) return cur;
      cur = cur.parentNode;
    }
    return this.docRoot;
  }

  selectNodeContents(node: FixtureNode): void {
    this.startContainer = node;
    this.startOffset = 0;
    this.endContainer = node;
    this.endOffset = node instanceof FixtureText ? (node.nodeValue?.length ?? 0) : node.childNodes.length;
  }

  setStart(node: FixtureNode, offset: number): void {
    this.startContainer = node;
    this.startOffset = offset;
  }

  setEnd(node: FixtureNode, offset: number): void {
    this.endContainer = node;
    this.endOffset = offset;
  }

  collapse(toStart: boolean): void {
    if (toStart) {
      this.endContainer = this.startContainer;
      this.endOffset = this.startOffset;
    } else {
      this.startContainer = this.endContainer;
      this.startOffset = this.endOffset;
    }
  }

  cloneRange(): FakeRange {
    const copy = new FakeRange(this.docRoot);
    copy.startContainer = this.startContainer;
    copy.startOffset = this.startOffset;
    copy.endContainer = this.endContainer;
    copy.endOffset = this.endOffset;
    return copy;
  }

  toString(): string {
    if (this.startContainer === this.endContainer) {
      if (this.startContainer instanceof FixtureText) {
        return this.startContainer.data.slice(this.startOffset, this.endOffset);
      }
      if (this.startOffset === this.endOffset) return '';
      return this.startContainer.textContent ?? '';
    }
    const textNodes = collectTextNodes(this.commonAncestorContainer);
    let result = '';
    let inside = false;
    for (const node of textNodes) {
      const value = node.data;
      if (node === this.startContainer) {
        inside = true;
        result += value.slice(this.startOffset);
      } else if (node === this.endContainer) {
        result += value.slice(0, this.endOffset);
        break;
      } else if (inside) {
        result += value;
      }
    }
    return result;
  }
}

class FakeSelection {
  private ranges: FakeRange[] = [];
  get rangeCount(): number {
    return this.ranges.length;
  }
  getRangeAt(index: number): FakeRange {
    return this.ranges[index];
  }
  removeAllRanges(): void {
    this.ranges = [];
  }
  addRange(range: FakeRange): void {
    this.ranges = [range];
  }
}

interface SelectionEnv {
  selection: FakeSelection;
  dom: ReturnType<typeof createDomFixture>;
  execCommands: Array<{ command: string; value: string }>;
  setExecCommandHandler(fn: (command: string, value: string) => boolean): void;
  cleanup(): void;
}

function setupComposerEnv(url = 'https://gemini.google.com/app'): SelectionEnv {
  const dom = createDomFixture({ url });
  const selection = new FakeSelection();
  const execCommands: Array<{ command: string; value: string }> = [];
  let execHandler: (command: string, value: string) => boolean = () => true;

  const prevClipboardEvent = (globalThis as Record<string, unknown>).ClipboardEvent;
  const prevDataTransfer = (globalThis as Record<string, unknown>).DataTransfer;
  const prevNodeFilter = (globalThis as Record<string, unknown>).NodeFilter;
  const prevInsertAdjacent = (FixtureElement.prototype as unknown as Record<string, unknown>).insertAdjacentElement;
  const prevInnerText = Object.getOwnPropertyDescriptor(FixtureElement.prototype, 'innerText');
  const prevNodeValue = Object.getOwnPropertyDescriptor(FixtureText.prototype, 'nodeValue');

  (globalThis as Record<string, unknown>).ClipboardEvent = FakeClipboardEvent;
  (globalThis as Record<string, unknown>).DataTransfer = FakeDataTransfer;
  (globalThis as Record<string, unknown>).NodeFilter = { SHOW_TEXT: 4 };

  const doc = dom.document as unknown as Record<string, unknown>;
  doc.createRange = () => new FakeRange(dom.document.body);
  doc.createTreeWalker = (root: FixtureNode) => {
    const nodes = collectTextNodes(root);
    let idx = -1;
    return {
      nextNode: () => {
        idx += 1;
        return idx < nodes.length ? nodes[idx] : null;
      }
    };
  };
  doc.execCommand = (command: string, _showUi: boolean, value: string) => {
    execCommands.push({ command, value });
    return execHandler(command, value);
  };
  (dom.window as unknown as { getSelection: () => FakeSelection }).getSelection = () => selection;

  (FixtureElement.prototype as unknown as {
    insertAdjacentElement(position: string, el: FixtureElement): FixtureElement | null;
  }).insertAdjacentElement = function insertAdjacentElement(position: string, el: FixtureElement) {
    if (position === 'afterend' && this.parentNode) {
      const next = this.nextSibling;
      this.parentNode.insertBefore(el, next);
      return el;
    }
    return null;
  };

  Object.defineProperty(FixtureElement.prototype, 'innerText', {
    configurable: true,
    get() {
      return this.textContent ?? '';
    },
    set(value: string) {
      this.textContent = value;
    }
  });
  Object.defineProperty(FixtureText.prototype, 'nodeValue', {
    configurable: true,
    get() {
      return this.data;
    },
    set(value: string) {
      this.data = value;
    }
  });

  return {
    selection,
    dom,
    execCommands,
    setExecCommandHandler(fn) {
      execHandler = fn;
    },
    cleanup() {
      disposePromptButton();
      if (prevClipboardEvent === undefined) delete (globalThis as Record<string, unknown>).ClipboardEvent;
      else (globalThis as Record<string, unknown>).ClipboardEvent = prevClipboardEvent;
      if (prevDataTransfer === undefined) delete (globalThis as Record<string, unknown>).DataTransfer;
      else (globalThis as Record<string, unknown>).DataTransfer = prevDataTransfer;
      if (prevNodeFilter === undefined) delete (globalThis as Record<string, unknown>).NodeFilter;
      else (globalThis as Record<string, unknown>).NodeFilter = prevNodeFilter;
      if (prevInsertAdjacent === undefined) {
        delete (FixtureElement.prototype as unknown as Record<string, unknown>).insertAdjacentElement;
      } else {
        (FixtureElement.prototype as unknown as Record<string, unknown>).insertAdjacentElement = prevInsertAdjacent;
      }
      if (prevInnerText) Object.defineProperty(FixtureElement.prototype, 'innerText', prevInnerText);
      else delete (FixtureElement.prototype as unknown as Record<string, unknown>).innerText;
      if (prevNodeValue) Object.defineProperty(FixtureText.prototype, 'nodeValue', prevNodeValue);
      else delete (FixtureText.prototype as unknown as Record<string, unknown>).nodeValue;
      restoreDomGlobals();
    }
  };
}

function asHtml(el: FixtureElement): HTMLElement {
  return el as unknown as HTMLElement;
}

test('findComposer and findLexicalEditor detect direct, wrapped, and legacy Lexical nodes while rejecting false', () => {
  const env = setupComposerEnv();
  try {
    const main = addElement(env.dom.document.body, 'main');

    // Direct [data-lexical-editor="true"] without role="textbox" or data-test-id
    const direct = addElement(main, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    direct.setBoundingClientRect({ left: 200, top: 700, width: 600, height: 60 });
    assert.equal(findComposer(), asHtml(direct));
    assert.equal(findLexicalEditor(asHtml(direct)), asHtml(direct));

    // Wrapped [data-test-id="prompt-input"] > [data-lexical-editor="true"]
    direct.remove();
    const wrapper = addElement(main, 'div', { 'data-test-id': 'prompt-input' });
    wrapper.setBoundingClientRect({ left: 200, top: 700, width: 600, height: 60 });
    const inner = addElement(wrapper, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true', role: 'textbox' });
    inner.setBoundingClientRect({ left: 208, top: 708, width: 584, height: 44 });
    inner.focus();
    assert.equal(findComposer(), asHtml(wrapper));
    assert.equal(findLexicalEditor(asHtml(wrapper)), asHtml(inner));

    // data-lexical-editor="false" must NOT be treated as Lexical
    inner.setAttribute('data-lexical-editor', 'false');
    assert.equal(findLexicalEditor(asHtml(wrapper)), null);
    assert.equal(findLexicalEditor(asHtml(inner)), null);

    // Legacy empty boolean attribute remains supported
    inner.setAttribute('data-lexical-editor', '');
    assert.equal(findLexicalEditor(asHtml(wrapper)), null);
    assert.equal(findLexicalEditor(asHtml(inner)), asHtml(inner));
  } finally {
    env.cleanup();
  }
});

test('insertPrompt dispatches paste directly to wrapped and direct [data-lexical-editor="true"] targets and preserves placeholder selection', () => {
  const env = setupComposerEnv();
  try {
    const main = addElement(env.dom.document.body, 'main');
    const wrapper = addElement(main, 'div', { 'data-test-id': 'prompt-input' });
    wrapper.setBoundingClientRect({ left: 200, top: 700, width: 600, height: 60 });
    const lexical = addElement(wrapper, 'div', {
      'data-lexical-editor': 'true',
      contenteditable: 'true',
      role: 'textbox'
    });
    lexical.setBoundingClientRect({ left: 208, top: 708, width: 584, height: 44 });

    const pasteTargets: unknown[] = [];
    const pastedPayloads: string[] = [];
    let selectionChangeCount = 0;

    env.dom.document.addEventListener('selectionchange', () => {
      selectionChangeCount += 1;
    });
    lexical.addEventListener('paste', (event) => {
      const clip = event as FakeClipboardEvent;
      pasteTargets.push(event.target);
      const text = clip.clipboardData?.getData('text/plain') ?? '';
      pastedPayloads.push(text);
      event.preventDefault();
      // Simulate Lexical inserting two paragraphs for a multiline prompt
      lexical.replaceChildren();
      for (const line of text.split('\n')) {
        const p = addElement(lexical, 'p');
        p.appendChild(env.dom.document.createTextNode(line));
      }
    });

    const initialRange = new FakeRange(env.dom.document.body);
    initialRange.selectNodeContents(lexical);
    initialRange.collapse(false);
    env.selection.addRange(initialRange);

    const session = captureComposer(asHtml(wrapper));
    const inserted = insertPrompt(session, 'Header line\nReview {{topic}} now');
    assert.equal(inserted, true);
    assert.deepEqual(pasteTargets, [lexical]);
    assert.deepEqual(pastedPayloads, ['Header line\nReview {{topic}} now']);
    assert.equal(env.execCommands.length, 0);
    assert.equal(env.dom.document.activeElement, lexical);
    assert.equal(env.selection.getRangeAt(0).toString(), '{{topic}}');
    assert.ok(selectionChangeCount >= 2);
    assert.equal(env.dom.document.activeElement, lexical);

    // Slash replacement selects the inner Lexical contents when draft is "/"
    lexical.replaceChildren();
    lexical.appendChild(env.dom.document.createTextNode('/'));
    const slashRange = new FakeRange(env.dom.document.body);
    slashRange.selectNodeContents(lexical);
    slashRange.collapse(false);
    env.selection.addRange(slashRange);
    const slashSession = captureComposer(asHtml(wrapper), true);
    const replaced = insertPrompt(slashSession, 'Quick summary');
    assert.equal(replaced, true);
    assert.equal(pastedPayloads.at(-1), 'Quick summary');
  } finally {
    env.cleanup();
  }
});

test('insertPrompt keeps direct Lexical paste and non-Lexical contenteditable/textarea fallbacks working', () => {
  const env = setupComposerEnv();
  try {
    const main = addElement(env.dom.document.body, 'main');

    // Direct Lexical editor
    const directLex = addElement(main, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    directLex.setBoundingClientRect({ left: 200, top: 700, width: 600, height: 60 });
    let directPasteHit = false;
    directLex.addEventListener('paste', (event) => {
      directPasteHit = event.target === directLex;
      event.preventDefault();
      directLex.replaceChildren();
      directLex.appendChild(env.dom.document.createTextNode('Hi {{name}}'));
    });
    const lexRange = new FakeRange(env.dom.document.body);
    lexRange.selectNodeContents(directLex);
    lexRange.collapse(false);
    env.selection.addRange(lexRange);
    assert.equal(insertPrompt(captureComposer(asHtml(directLex)), 'Hi {{name}}'), true);
    assert.equal(directPasteHit, true);
    assert.equal(env.selection.getRangeAt(0).toString(), '{{name}}');
    directLex.remove();

    // Non-Lexical contenteditable fallback uses execCommand
    const plainEditable = addElement(main, 'div', { contenteditable: 'true', role: 'textbox' });
    plainEditable.setBoundingClientRect({ left: 200, top: 700, width: 600, height: 60 });
    env.setExecCommandHandler((cmd, value) => {
      assert.equal(cmd, 'insertText');
      plainEditable.appendChild(env.dom.document.createTextNode(value));
      return true;
    });
    const editableRange = new FakeRange(env.dom.document.body);
    editableRange.selectNodeContents(plainEditable);
    editableRange.collapse(false);
    env.selection.addRange(editableRange);
    assert.equal(insertPrompt(captureComposer(asHtml(plainEditable)), 'Check {{item}}'), true);
    assert.equal(env.execCommands.at(-1)?.command, 'insertText');
    assert.equal(env.selection.getRangeAt(0).toString(), '{{item}}');
    plainEditable.remove();

    // HTMLTextAreaElement fallback uses execCommand and setSelectionRange
    const inputArea = addElement(main, 'div', { class: 'input-area' });
    const textarea = addElement(inputArea, 'textarea', { 'aria-label': 'Message Gemini' }) as unknown as FixtureTextAreaElement;
    textarea.setBoundingClientRect({ left: 200, top: 700, width: 600, height: 60 });
    let selectionArgs: [number, number] | null = null;
    textarea.selectionStart = 0;
    textarea.selectionEnd = 0;
    (textarea as unknown as { setSelectionRange: (s: number, e: number) => void }).setSelectionRange = (s, e) => {
      textarea.selectionStart = s;
      textarea.selectionEnd = e;
      selectionArgs = [s, e];
    };
    env.setExecCommandHandler((cmd, value) => {
      assert.equal(cmd, 'insertText');
      textarea.value = value;
      return true;
    });
    assert.equal(insertPrompt(captureComposer(asHtml(textarea)), 'Ask {{target}}'), true);
    assert.equal(env.execCommands.at(-1)?.command, 'insertText');
    assert.deepEqual(selectionArgs, [4, 14]);
  } finally {
    env.cleanup();
  }
});

test('findComposerRoot resolves legacy roots and Base UI wrappers while refusing main, body, tall shells, and conversation containers', () => {
  const env = setupComposerEnv();
  try {
    const body = env.dom.document.body;

    // 1. Legacy roots
    for (const makeLegacy of [
      () => addElement(body, 'input-area-v2'),
      () => addElement(body, 'div', { 'data-node-type': 'input-area' }),
      () => addElement(body, 'div', { class: 'input-area' }),
      () => addElement(body, 'form')
    ]) {
      const legacy = makeLegacy();
      const editor = addElement(legacy, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
      assert.equal(findComposerRoot(asHtml(editor)), asHtml(legacy));
      legacy.remove();
    }

    // 2. Base UI wrapper without <form>, with display:contents layer and compact toolbar row
    const main = addElement(body, 'main');
    main.setBoundingClientRect({ left: 0, top: 0, width: 1280, height: 900 });
    const card = addElement(main, 'div', { class: 'composer-card' });
    card.setBoundingClientRect({ left: 260, top: 700, width: 720, height: 132 });
    const contentsWrap = addElement(card, 'div');
    contentsWrap.style.setProperty('display', 'contents');
    const editorWrap = addElement(contentsWrap, 'div');
    editorWrap.setBoundingClientRect({ left: 272, top: 712, width: 696, height: 60 });
    const editor = addElement(editorWrap, 'div', { 'data-test-id': 'prompt-input' });
    editor.setBoundingClientRect({ left: 272, top: 712, width: 696, height: 60 });
    const toolbar = addElement(card, 'div');
    toolbar.setBoundingClientRect({ left: 272, top: 780, width: 696, height: 40 });
    const uploadBtn = addElement(toolbar, 'button', { 'aria-label': 'Dateien hinzufügen' });
    uploadBtn.setBoundingClientRect({ left: 280, top: 784, width: 36, height: 36 });
    assert.equal(findComposerRoot(asHtml(editor)), asHtml(card));

    // display:contents itself must never be returned even if it wraps a toolbar
    main.remove();

    // 3. Strictly refuse <main> and [role="main"] and <body>
    const bareMain = addElement(body, 'main');
    bareMain.setBoundingClientRect({ left: 200, top: 700, width: 720, height: 120 });
    const bareEditor = addElement(bareMain, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    bareEditor.setBoundingClientRect({ left: 200, top: 700, width: 700, height: 60 });
    const bareBtn = addElement(bareMain, 'button', { 'aria-label': 'Upload' });
    bareBtn.setBoundingClientRect({ left: 210, top: 770, width: 36, height: 36 });
    assert.equal(findComposerRoot(asHtml(bareEditor)), asHtml(bareEditor));
    bareMain.remove();

    const roleMain = addElement(body, 'div', { role: 'main' });
    roleMain.setBoundingClientRect({ left: 200, top: 700, width: 720, height: 120 });
    const roleMainEditor = addElement(roleMain, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    roleMainEditor.setBoundingClientRect({ left: 200, top: 700, width: 700, height: 60 });
    const roleMainBtn = addElement(roleMain, 'button', { 'aria-label': 'Upload' });
    roleMainBtn.setBoundingClientRect({ left: 210, top: 770, width: 36, height: 36 });
    assert.equal(findComposerRoot(asHtml(roleMainEditor)), asHtml(roleMainEditor));
    roleMain.remove();

    const directBodyEditor = addElement(body, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    directBodyEditor.setBoundingClientRect({ left: 200, top: 700, width: 700, height: 60 });
    const directBodyBtn = addElement(body, 'button', { 'aria-label': 'Upload' });
    directBodyBtn.setBoundingClientRect({ left: 210, top: 770, width: 36, height: 36 });
    assert.equal(findComposerRoot(asHtml(directBodyEditor)), asHtml(directBodyEditor));
    directBodyEditor.remove();
    directBodyBtn.remove();

    // 4. Refuse overly tall ancestor wrapper
    const tallShell = addElement(body, 'div', { class: 'tall-shell' });
    tallShell.setBoundingClientRect({ left: 200, top: 100, width: 760, height: 700 });
    const tallEditor = addElement(tallShell, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    tallEditor.setBoundingClientRect({ left: 220, top: 700, width: 700, height: 60 });
    const tallBtn = addElement(tallShell, 'button', { 'aria-label': 'Upload' });
    tallBtn.setBoundingClientRect({ left: 220, top: 768, width: 36, height: 36 });
    assert.equal(findComposerRoot(asHtml(tallEditor)), asHtml(tallEditor));
    tallShell.remove();

    // 5. Refuse wrapper containing conversation messages
    const threadShell = addElement(body, 'div', { class: 'thread-shell' });
    threadShell.setBoundingClientRect({ left: 200, top: 600, width: 760, height: 220 });
    addElement(threadShell, 'model-response');
    const threadEditor = addElement(threadShell, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    threadEditor.setBoundingClientRect({ left: 220, top: 700, width: 700, height: 60 });
    const threadBtn = addElement(threadShell, 'button', { 'aria-label': 'Upload' });
    threadBtn.setBoundingClientRect({ left: 220, top: 768, width: 36, height: 36 });
    assert.equal(findComposerRoot(asHtml(threadEditor)), asHtml(threadEditor));
    threadShell.remove();

    // 6. Ignore already-injected extension button when deciding wrapper eligibility
    const onlyInjectedWrap = addElement(body, 'div');
    onlyInjectedWrap.setBoundingClientRect({ left: 200, top: 700, width: 720, height: 120 });
    const onlyInjectedEditor = addElement(onlyInjectedWrap, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    onlyInjectedEditor.setBoundingClientRect({ left: 210, top: 710, width: 700, height: 60 });
    const injectedBtn = addElement(onlyInjectedWrap, 'button', { 'data-gp-prompt-btn': 'true' });
    injectedBtn.setBoundingClientRect({ left: 210, top: 778, width: 36, height: 36 });
    assert.equal(findComposerRoot(asHtml(onlyInjectedEditor)), asHtml(onlyInjectedEditor));
  } finally {
    env.cleanup();
  }
});

interface LocaleToolbarFixture {
  locale: string;
  toolsLabel: string;
  uploadLabel: string;
  micLabel: string;
  speedLabel: string;
  thinkingLabel: string;
  chatLabel: string;
  taskLabel: string;
}

const ALL_LOCALE_FIXTURES: LocaleToolbarFixture[] = [
  {
    locale: 'de',
    toolsLabel: 'Werkzeuge',
    uploadLabel: 'Dateien hinzufügen',
    micLabel: 'Diktieren',
    speedLabel: 'Schnell',
    thinkingLabel: 'Schlussfolgern',
    chatLabel: 'Chat',
    taskLabel: 'Aufgabe'
  },
  {
    locale: 'en',
    toolsLabel: 'Tools',
    uploadLabel: 'Add files',
    micLabel: 'Dictate',
    speedLabel: 'Fast',
    thinkingLabel: 'Thinking',
    chatLabel: 'Chat',
    taskLabel: 'Task'
  },
  {
    locale: 'it',
    toolsLabel: 'Strumenti',
    uploadLabel: 'Aggiungi file',
    micLabel: 'Dettatura',
    speedLabel: 'Veloce',
    thinkingLabel: 'Ragionamento',
    chatLabel: 'Chat',
    taskLabel: 'Attività'
  },
  {
    locale: 'ja',
    toolsLabel: 'ツール',
    uploadLabel: 'ファイルを追加',
    micLabel: '音声入力',
    speedLabel: '高速',
    thinkingLabel: '推論',
    chatLabel: 'チャット',
    taskLabel: 'タスク'
  },
  {
    locale: 'ko',
    toolsLabel: '도구',
    uploadLabel: '파일 추가',
    micLabel: '음성 입력',
    speedLabel: '빠름',
    thinkingLabel: '추론',
    chatLabel: '채팅',
    taskLabel: '작업'
  },
  {
    locale: 'pt_BR',
    toolsLabel: 'Ferramentas',
    uploadLabel: 'Adicionar arquivos',
    micLabel: 'Microfone',
    speedLabel: 'Rápido',
    thinkingLabel: 'Raciocínio',
    chatLabel: 'Conversa',
    taskLabel: 'Tarefa'
  },
  {
    locale: 'vi',
    toolsLabel: 'Công cụ',
    uploadLabel: 'Thêm tệp',
    micLabel: 'Nhập bằng giọng nói',
    speedLabel: 'Nhanh',
    thinkingLabel: 'Suy luận',
    chatLabel: 'Trò chuyện',
    taskLabel: 'Tác vụ'
  },
  {
    locale: 'zh_CN',
    toolsLabel: '工具',
    uploadLabel: '上传文件',
    micLabel: '麦克风',
    speedLabel: '快速',
    thinkingLabel: '思考',
    chatLabel: '聊天',
    taskLabel: '任务'
  },
  {
    locale: 'zh_TW',
    toolsLabel: '工具',
    uploadLabel: '上傳檔案',
    micLabel: '麥克風',
    speedLabel: '極速',
    thinkingLabel: '推理',
    chatLabel: '聊天',
    taskLabel: '任務'
  }
];

test('isIgnoredControl rejects mic, speed, thinking, and Chat/Task toggles across all 9 shipped locales', () => {
  const env = setupComposerEnv();
  try {
    for (const fixture of ALL_LOCALE_FIXTURES) {
      const card = addElement(env.dom.document.body, 'div');
      const micBtn = addElement(card, 'button', { 'aria-label': fixture.micLabel });
      const speedBtn = addElement(card, 'button', {}, fixture.speedLabel);
      const thinkingBtn = addElement(card, 'button', {}, fixture.thinkingLabel);
      const chatToggle = addElement(card, 'button', {}, fixture.chatLabel);
      const taskToggle = addElement(card, 'button', {}, fixture.taskLabel);
      const iconOnlyTaskToggle = addElement(card, 'button', { 'aria-label': fixture.taskLabel });
      const toolsBtn = addElement(card, 'button', { 'aria-label': fixture.toolsLabel });
      const uploadBtn = addElement(card, 'button', { 'aria-label': fixture.uploadLabel });

      assert.equal(isIgnoredControl(asHtml(micBtn)), true, `${fixture.locale} mic`);
      assert.equal(isIgnoredControl(asHtml(speedBtn)), true, `${fixture.locale} speed`);
      assert.equal(isIgnoredControl(asHtml(thinkingBtn)), true, `${fixture.locale} thinking`);
      assert.equal(isIgnoredControl(asHtml(chatToggle)), true, `${fixture.locale} chat`);
      assert.equal(isIgnoredControl(asHtml(taskToggle)), true, `${fixture.locale} task`);
      assert.equal(isIgnoredControl(asHtml(iconOnlyTaskToggle)), true, `${fixture.locale} icon-only task`);
      assert.equal(isIgnoredControl(asHtml(toolsBtn)), false, `${fixture.locale} tools`);
      assert.equal(isIgnoredControl(asHtml(uploadBtn)), false, `${fixture.locale} upload`);

      card.remove();
    }
  } finally {
    env.cleanup();
  }
});

test('injectPromptButton anchors accurately on Base UI toolbars without simplified-input-menu across all 9 locales', () => {
  for (const fixture of ALL_LOCALE_FIXTURES) {
    const env = setupComposerEnv();
    try {
      const main = addElement(env.dom.document.body, 'main');
      main.setBoundingClientRect({ left: 0, top: 0, width: 1280, height: 900 });

      // No <form>, no simplified-input-menu, no .leading-actions-wrapper, no bard-mode-menu-button
      const card = addElement(main, 'div', { class: 'base-ui-composer' });
      card.setBoundingClientRect({ left: 280, top: 690, width: 700, height: 130 });
      const editorWrap = addElement(card, 'div', { 'data-test-id': 'prompt-input' });
      editorWrap.setBoundingClientRect({ left: 292, top: 700, width: 676, height: 58 });
      const lexical = addElement(editorWrap, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
      lexical.setBoundingClientRect({ left: 292, top: 700, width: 676, height: 58 });

      const toolbarRow = addElement(card, 'div', { class: 'toolbar-row' });
      toolbarRow.style.setProperty('display', 'flex');
      toolbarRow.style.setProperty('flex-direction', 'row');
      toolbarRow.setBoundingClientRect({ left: 292, top: 766, width: 676, height: 42 });

      const uploadBtn = addElement(toolbarRow, 'button', { 'aria-label': fixture.uploadLabel });
      uploadBtn.setBoundingClientRect({ left: 296, top: 769, width: 36, height: 36 });

      const toolsBtn = addElement(toolbarRow, 'button', { 'aria-label': fixture.toolsLabel }, fixture.toolsLabel);
      toolsBtn.setBoundingClientRect({ left: 340, top: 769, width: 84, height: 36 });

      // Distractor controls positioned on the LEFT side (closer to composer center than Tools!)
      const taskToggle = addElement(toolbarRow, 'button', {}, fixture.taskLabel);
      taskToggle.setBoundingClientRect({ left: 436, top: 769, width: 64, height: 36 });

      const speedBtn = addElement(toolbarRow, 'button', {}, fixture.speedLabel);
      speedBtn.setBoundingClientRect({ left: 508, top: 769, width: 64, height: 36 });

      const thinkingBtn = addElement(toolbarRow, 'button', {}, fixture.thinkingLabel);
      thinkingBtn.setBoundingClientRect({ left: 580, top: 769, width: 64, height: 36 });

      const micBtn = addElement(toolbarRow, 'button', { 'aria-label': fixture.micLabel });
      micBtn.setBoundingClientRect({ left: 612, top: 769, width: 36, height: 36 });

      let clicks = 0;
      const dispose = injectPromptButton(() => {
        clicks += 1;
      });
      const injected = env.dom.document.getElementById('gp-prompt-btn');
      assert.ok(injected, `${fixture.locale}: Prompt Library button should be injected`);
      assert.equal(injected.parentElement, toolbarRow, `${fixture.locale}: injected inside horizontal flex row`);
      assert.equal(injected.previousSibling, toolsBtn, `${fixture.locale}: anchored immediately after Tools button`);
      assert.notEqual(injected.previousSibling, taskToggle, `${fixture.locale}: must not anchor after Task toggle`);
      assert.notEqual(injected.previousSibling, speedBtn, `${fixture.locale}: must not anchor after Speed switcher`);
      assert.notEqual(injected.previousSibling, thinkingBtn, `${fixture.locale}: must not anchor after Thinking switcher`);
      assert.notEqual(injected.previousSibling, micBtn, `${fixture.locale}: must not anchor after Mic button`);

      injected.click();
      assert.equal(clicks, 1);
      dispose();
    } finally {
      env.cleanup();
    }
  }
});

test('pickLeftSideFallbackAnchor chooses the rightmost left-side button and avoids right-side or ignored controls', () => {
  const env = setupComposerEnv();
  try {
    const composer = addElement(env.dom.document.body, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    composer.setBoundingClientRect({ left: 200, top: 700, width: 600, height: 60 }); // midX = 500

    const firstLeft = addElement(env.dom.document.body, 'button', { 'aria-label': 'Add' });
    firstLeft.setBoundingClientRect({ left: 210, top: 768, width: 36, height: 36 });
    const secondLeft = addElement(env.dom.document.body, 'button', { 'aria-label': 'Options' });
    secondLeft.setBoundingClientRect({ left: 260, top: 768, width: 36, height: 36 });
    const rightSide = addElement(env.dom.document.body, 'button', { 'aria-label': 'Send' });
    rightSide.setBoundingClientRect({ left: 740, top: 768, width: 36, height: 36 });

    const picked = pickLeftSideFallbackAnchor(
      [asHtml(firstLeft), asHtml(secondLeft), asHtml(rightSide)],
      asHtml(composer)
    );
    assert.equal(picked, asHtml(secondLeft));

    // When only right-side buttons exist, returns undefined
    assert.equal(pickLeftSideFallbackAnchor([asHtml(rightSide)], asHtml(composer)), undefined);
  } finally {
    env.cleanup();
  }
});

test('injector falls back cleanly to non-ignored left-side button in Base UI toolbar without Tools label (de / ja)', () => {
  for (const fixture of ALL_LOCALE_FIXTURES.filter((f) => f.locale === 'de' || f.locale === 'ja')) {
    const env = setupComposerEnv();
    try {
      const main = addElement(env.dom.document.body, 'main');
      main.setBoundingClientRect({ left: 0, top: 0, width: 1280, height: 900 });
      const card = addElement(main, 'div', { class: 'base-ui-composer' });
      card.setBoundingClientRect({ left: 280, top: 690, width: 700, height: 130 });
      const editor = addElement(card, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
      editor.setBoundingClientRect({ left: 292, top: 700, width: 676, height: 58 });

      const toolbarRow = addElement(card, 'div');
      toolbarRow.style.setProperty('display', 'flex');
      toolbarRow.style.setProperty('flex-direction', 'row');
      toolbarRow.setBoundingClientRect({ left: 292, top: 766, width: 676, height: 42 });

      // Generic '+' button with no tool/upload hint
      const plusBtn = addElement(toolbarRow, 'button', { 'aria-label': '+' });
      plusBtn.setBoundingClientRect({ left: 300, top: 769, width: 36, height: 36 });

      // Ignored controls closer to the middle must be skipped
      const taskToggle = addElement(toolbarRow, 'button', {}, fixture.taskLabel);
      taskToggle.setBoundingClientRect({ left: 420, top: 769, width: 64, height: 36 });
      const speedBtn = addElement(toolbarRow, 'button', {}, fixture.speedLabel);
      speedBtn.setBoundingClientRect({ left: 500, top: 769, width: 64, height: 36 });
      const micBtn = addElement(toolbarRow, 'button', { 'aria-label': fixture.micLabel });
      micBtn.setBoundingClientRect({ left: 580, top: 769, width: 36, height: 36 });

      const dispose = injectPromptButton(() => {});
      const injected = env.dom.document.getElementById('gp-prompt-btn');
      assert.ok(injected, `${fixture.locale}: button should inject next to generic + button`);
      assert.equal(injected.previousSibling, plusBtn, `${fixture.locale}: must anchor next to + button`);
      assert.notEqual(injected.previousSibling, taskToggle);
      assert.notEqual(injected.previousSibling, speedBtn);
      assert.notEqual(injected.previousSibling, micBtn);
      dispose();
    } finally {
      env.cleanup();
    }
  }
});

test('live Gemini DOM shapes: chat-spark-toggle, 对话/對話, 上传和工具, 语音输入, and Latin word-boundary guards', () => {
  const env = setupComposerEnv();
  try {
    const main = addElement(env.dom.document.body, 'main');
    main.setBoundingClientRect({ left: 0, top: 0, width: 1280, height: 900 });

    const inputArea = addElement(main, 'input-area-v2');
    inputArea.setBoundingClientRect({ left: 280, top: 690, width: 700, height: 130 });
    const editor = addElement(inputArea, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    editor.setBoundingClientRect({ left: 292, top: 700, width: 676, height: 58 });
    const simplifiedMenu = addElement(inputArea, 'simplified-input-menu');
    simplifiedMenu.setBoundingClientRect({ left: 292, top: 766, width: 44, height: 42 });
    const uploadAndToolsBtn = addElement(simplifiedMenu, 'button', { 'aria-label': '上传和工具' });
    uploadAndToolsBtn.setBoundingClientRect({ left: 296, top: 769, width: 36, height: 36 });

    const micWrapper = addElement(inputArea, 'speech-dictation-mic-button');
    const micBtn = addElement(micWrapper, 'button', { 'aria-label': '语音输入 (^⇧D)' });
    micBtn.setBoundingClientRect({ left: 600, top: 769, width: 36, height: 36 });
    const modeBtn = addElement(inputArea, 'button', {
      'data-test-id': 'bard-mode-menu-button',
      'aria-label': '打开模式选择器，当前模式为“自动”'
    });
    modeBtn.setBoundingClientRect({ left: 520, top: 769, width: 72, height: 36 });

    // Sibling <chat-spark-toggle> right after </input-area-v2>
    const sparkToggle = addElement(main, 'chat-spark-toggle');
    const segRow = addElement(sparkToggle, 'gem-segmented-button-row');
    const chatZhCn = addElement(segRow, 'button', { 'data-value': '0' }, '对话');
    const taskZhCn = addElement(segRow, 'button', { 'data-value': '40' }, '任务');

    // Standalone 对话 / 對話 labels even without chat-spark-toggle wrapper
    const standaloneZhCn = addElement(main, 'button', {}, '对话');
    const standaloneZhTw = addElement(main, 'button', {}, '對話');
    const uploadZhTw = addElement(main, 'button', { 'aria-label': '上傳和工具' });
    const micZhTw = addElement(main, 'button', { 'aria-label': '語音輸入' });

    // Arbitrary button inside <chat-spark-toggle> must be ignored regardless of label
    const unknownSparkBtn = addElement(sparkToggle, 'button', { 'aria-label': 'Custom' }, 'Custom');

    assert.equal(isIgnoredControl(asHtml(uploadAndToolsBtn)), false);
    assert.equal(isIgnoredControl(asHtml(uploadZhTw)), false);
    assert.equal(isIgnoredControl(asHtml(micBtn)), true);
    assert.equal(isIgnoredControl(asHtml(micZhTw)), true);
    assert.equal(isIgnoredControl(asHtml(modeBtn)), true);
    assert.equal(isIgnoredControl(asHtml(chatZhCn)), true);
    assert.equal(isIgnoredControl(asHtml(taskZhCn)), true);
    assert.equal(isIgnoredControl(asHtml(unknownSparkBtn)), true);
    assert.equal(isIgnoredControl(asHtml(standaloneZhCn)), true);
    assert.equal(isIgnoredControl(asHtml(standaloneZhTw)), true);

    // Latin word-boundary checks: must NOT false-match unrelated longer words
    const scaricaBtn = addElement(main, 'button', { 'aria-label': 'Scarica' });
    const ricaricaBtn = addElement(main, 'button', { 'aria-label': 'Ricarica' });
    const dettagliBtn = addElement(main, 'button', { 'aria-label': 'Dettagli' });
    const bedenkenBtn = addElement(main, 'button', { 'aria-label': 'Bedenken' });
    assert.equal(isIgnoredControl(asHtml(dettagliBtn)), false, 'detta must not match dettagli');
    assert.equal(isIgnoredControl(asHtml(bedenkenBtn)), false, 'denken must not match bedenken');

    // Also verify injection chooses 上传和工具 over chat-spark-toggle/mode/mic and skips scarica/ricarica
    scaricaBtn.setBoundingClientRect({ left: 360, top: 769, width: 36, height: 36 });
    ricaricaBtn.setBoundingClientRect({ left: 400, top: 769, width: 36, height: 36 });
    const dispose = injectPromptButton(() => {});
    const injected = env.dom.document.getElementById('gp-prompt-btn');
    assert.ok(injected);
    assert.equal(injected.previousSibling, simplifiedMenu);
    dispose();

    // Verify scarica/ricarica do NOT outrank a real left-side upload button via UPLOAD_HINTS substring match
    const baseWrap = addElement(main, 'div');
    baseWrap.setBoundingClientRect({ left: 280, top: 690, width: 700, height: 130 });
    inputArea.remove();
    sparkToggle.remove();
    const baseEditor = addElement(baseWrap, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    baseEditor.setBoundingClientRect({ left: 292, top: 700, width: 676, height: 58 });
    const row = addElement(baseWrap, 'div');
    row.style.setProperty('display', 'flex');
    row.style.setProperty('flex-direction', 'row');
    row.setBoundingClientRect({ left: 292, top: 766, width: 676, height: 42 });
    const realCarica = addElement(row, 'button', { 'aria-label': 'Carica' });
    realCarica.setBoundingClientRect({ left: 296, top: 769, width: 36, height: 36 });
    const fakeScarica = addElement(row, 'button', { 'aria-label': 'Scarica' });
    fakeScarica.setBoundingClientRect({ left: 344, top: 769, width: 36, height: 36 });
    const fakeRicarica = addElement(row, 'button', { 'aria-label': 'Ricarica' });
    fakeRicarica.setBoundingClientRect({ left: 392, top: 769, width: 36, height: 36 });

    const dispose2 = injectPromptButton(() => {});
    const injected2 = env.dom.document.getElementById('gp-prompt-btn');
    assert.ok(injected2);
    assert.equal(injected2.previousSibling, realCarica, 'carica must outrank scarica/ricarica');
    assert.notEqual(injected2.previousSibling, fakeScarica);
    assert.notEqual(injected2.previousSibling, fakeRicarica);
    dispose2();
  } finally {
    env.cleanup();
  }
});

test('findComposerRoot skips inner inline-button wrapper to enclosing card without swallowing chat-spark-toggle or thrashing injected button', () => {
  const env = setupComposerEnv();
  try {
    const main = addElement(env.dom.document.body, 'main');
    main.setBoundingClientRect({ left: 0, top: 0, width: 1280, height: 900 });

    const outerFooter = addElement(main, 'div', { class: 'footer-shell' });
    outerFooter.setBoundingClientRect({ left: 260, top: 680, width: 740, height: 190 });

    const card = addElement(outerFooter, 'div', { class: 'composer-card' });
    card.setBoundingClientRect({ left: 280, top: 690, width: 700, height: 130 });

    const editorRow = addElement(card, 'div', { class: 'editor-row' });
    editorRow.setBoundingClientRect({ left: 292, top: 700, width: 676, height: 58 });
    const editor = addElement(editorRow, 'div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
    editor.setBoundingClientRect({ left: 292, top: 700, width: 620, height: 58 });
    const clearBtn = addElement(editorRow, 'button', { 'aria-label': 'Clear' });
    clearBtn.setBoundingClientRect({ left: 924, top: 710, width: 32, height: 32 });

    const toolbarRow = addElement(card, 'div', { class: 'toolbar-row' });
    toolbarRow.style.setProperty('display', 'flex');
    toolbarRow.style.setProperty('flex-direction', 'row');
    toolbarRow.setBoundingClientRect({ left: 292, top: 766, width: 676, height: 42 });
    const toolsBtn = addElement(toolbarRow, 'button', { 'aria-label': 'Tools' }, 'Tools');
    toolsBtn.setBoundingClientRect({ left: 300, top: 769, width: 84, height: 36 });

    const sparkToggle = addElement(outerFooter, 'chat-spark-toggle');
    addElement(sparkToggle, 'button', {}, 'Chat');
    addElement(sparkToggle, 'button', {}, 'Task');

    assert.equal(findComposerRoot(asHtml(editor)), asHtml(card));

    const dispose = injectPromptButton(() => {});
    const injected = env.dom.document.getElementById('gp-prompt-btn');
    assert.ok(injected);
    assert.equal(injected.parentElement, toolbarRow);
    assert.equal(injected.previousSibling, toolsBtn);

    // Subsequent unrelated DOM mutation must keep the same injected button instance in place
    const stray = addElement(main, 'div');
    env.dom.window.dispatchEvent(new FixtureEvent('popstate'));
    assert.equal(env.dom.document.getElementById('gp-prompt-btn'), injected);
    stray.remove();
    dispose();
  } finally {
    env.cleanup();
  }
});
