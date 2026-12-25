import { captureComposer, findComposer, getComposerPlainText } from './composer';
import { disposePromptButton, injectPromptButton } from './injector';
import { PromptPicker } from './picker';
import { type PromptStore, promptStore } from './store';

let triggerController: AbortController | null = null;
let activePicker: PromptPicker | null = null;

function resolvePicker(store: PromptStore): PromptPicker {
  if (store === promptStore) {
    return PromptPicker.getInstance(store);
  }
  if (!activePicker) {
    activePicker = new PromptPicker(store);
  }
  return activePicker;
}

function installPromptTriggers(store: PromptStore): () => void {
  triggerController?.abort();
  const controller = new AbortController();
  triggerController = controller;
  const { signal } = controller;

  let slashKeyTarget: EventTarget | null = null;
  let pendingSlash: HTMLElement | null = null;
  let composing = false;

  document.addEventListener('compositionstart', () => {
    composing = true;
    slashKeyTarget = null;
  }, { capture: true, signal });
  document.addEventListener('compositionend', () => { composing = false; }, { capture: true, signal });

  document.addEventListener('beforeinput', (event) => {
    pendingSlash = null;
    const keyTarget = slashKeyTarget;
    slashKeyTarget = null;
    if (!(keyTarget instanceof Node) || !(event.target instanceof Node) ||
        !(event instanceof InputEvent) || composing || event.isComposing ||
        event.inputType !== 'insertText' || event.data !== '/') return;

    const composer = findComposer();
    if (composer?.contains(keyTarget) && composer.contains(event.target) && !getComposerPlainText(composer).trim()) {
      pendingSlash = composer;
    }
  }, { capture: true, signal });

  document.addEventListener('beforeinput', (event) => {
    const composer = pendingSlash;
    if (!composer || !event.defaultPrevented) return;
    pendingSlash = null;
    // Lexical 在 beforeinput 中调用 preventDefault 并同步写入文本，不会再派发原生 input 事件。
    if (event.target instanceof Node && composer.contains(event.target) &&
        event instanceof InputEvent && event.inputType === 'insertText' && event.data === '/' &&
        !event.isComposing && getComposerPlainText(composer).trim() === '/') {
      resolvePicker(store).open(captureComposer(composer, true), composer);
    }
  }, { capture: false, signal });

  document.addEventListener('input', (event) => {
    const composer = pendingSlash;
    pendingSlash = null;
    if (composer && event.target instanceof Node && composer.contains(event.target) &&
        event instanceof InputEvent && event.inputType === 'insertText' && event.data === '/' &&
        !event.isComposing && getComposerPlainText(composer).trim() === '/') {
      resolvePicker(store).open(captureComposer(composer, true), composer);
    }
  }, { capture: true, signal });

  document.addEventListener('keyup', () => { slashKeyTarget = null; }, { capture: true, signal });
  document.addEventListener('keydown', (event) => {
    slashKeyTarget = event.key === '/' && !event.altKey && !event.ctrlKey && !event.metaKey &&
      !event.isComposing && !composing ? event.target : null;
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.code !== 'Slash' ||
        event.isComposing || composing || event.keyCode === 229) return;
    const composer = findComposer();
    if (!composer) return;
    const target = event.composedPath()[0];
    if (target instanceof HTMLElement && target !== composer &&
        target.closest('input, textarea, [contenteditable="true"], [role="dialog"]') &&
        !target.closest('.picker[aria-label="Prompt Library"]')) return;
    const picker = resolvePicker(store);
    if (picker.isEditing()) return;

    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) picker.toggle(composer, composer.contains(document.activeElement) ? composer : null);
  }, { capture: true, signal });

  return () => {
    if (triggerController === controller) {
      triggerController = null;
    }
    controller.abort();
  };
}

export function isUiOpen(): boolean {
  const picker = activePicker ?? PromptPicker.getActiveInstance();
  return picker ? picker.isVisible() : false;
}

export interface PromptsBootstrapOptions {
  store?: PromptStore;
}

export function bootstrap(options: PromptsBootstrapOptions = {}): { dispose(): void } {
  const store = options.store ?? promptStore;
  const disposeButton = injectPromptButton(() => {
    const composer = findComposer();
    if (composer) resolvePicker(store).toggle(composer, document.getElementById('gp-prompt-btn'));
  });
  const disposeTriggers = installPromptTriggers(store);

  return {
    dispose() {
      disposeTriggers();
      disposeButton();
      disposePromptButton();
      activePicker?.dispose();
      activePicker = null;
      PromptPicker.disposeInstance();
    }
  };
}
