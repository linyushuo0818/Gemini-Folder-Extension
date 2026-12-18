import { captureComposer, findComposer } from './composer';
import { initComposerMeter } from './composerMeter';
import { injectPromptButton } from './injector';
import { PromptPicker } from './picker';
import { initSlashCommands, insertPromptDirectly, isSlashCommandsOpen } from './slashCommands';
import type { Prompt } from './store';

let triggersInstalled = false;

function installPromptTriggers() {
  if (triggersInstalled) return;
  triggersInstalled = true;
  let composing = false;

  document.addEventListener('compositionstart', () => {
    composing = true;
  }, true);
  document.addEventListener('compositionend', () => {
    composing = false;
  }, true);

  document.addEventListener('keydown', (event) => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.code !== 'Slash' ||
        event.isComposing || composing || event.keyCode === 229) return;
    const composer = findComposer();
    if (!composer) return;
    const target = event.composedPath()[0];
    if (target instanceof HTMLElement && target !== composer &&
        target.closest('input, textarea, [contenteditable="true"], [role="dialog"]') &&
        !target.closest('.picker[aria-label="Prompt Library"]')) return;
    const picker = PromptPicker.getInstance();
    if (picker.isEditing()) return;

    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) picker.toggle(composer, composer.contains(document.activeElement) ? composer : null);
  }, true);
}

export function openPromptLibrary(): void {
  const composer = findComposer();
  if (composer) {
    PromptPicker.getInstance().open(captureComposer(composer, false), document.getElementById('gp-prompt-btn'));
  }
}

export function openNewPromptFromDraft(draftContent?: string): void {
  const composer = findComposer();
  if (composer) {
    PromptPicker.getInstance().openCreateFromDraft(captureComposer(composer, false), draftContent);
  }
}

export function triggerPrompt(prompt: Prompt): boolean {
  return insertPromptDirectly(prompt);
}

export function isUiOpen(): boolean {
  return PromptPicker.getInstance().isVisible() || isSlashCommandsOpen();
}

export function bootstrap() {
  injectPromptButton(() => {
    const composer = findComposer();
    if (composer) PromptPicker.getInstance().toggle(composer, document.getElementById('gp-prompt-btn'));
  });
  installPromptTriggers();
  initSlashCommands({ onOpenLibrary: openPromptLibrary });
  initComposerMeter({ onSaveAsPrompt: (draft) => openNewPromptFromDraft(draft) });
}
