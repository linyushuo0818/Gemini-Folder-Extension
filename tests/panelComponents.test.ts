import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTIVE_PROJECT_COLOR } from '../src/content/ui/icons';
import { ensureOverlayLayer, OVERLAY_STYLES_CSS } from '../src/content/ui/panel/overlayStyles';
import { ensurePanelRoot, PANEL_COLLAPSE_ANIMATION_MS, PANEL_STYLES_CSS, PROJECT_COLLAPSE_ANIMATION_MS } from '../src/content/ui/panel/panelStyles';
import { createProjectModal } from '../src/content/ui/panel/projectModal';
import { createSectionMenu } from '../src/content/ui/panel/sectionMenu';
import { createToast } from '../src/content/ui/panel/toast';
import { createProjectsPanel } from '../src/content/ui/projectsPanel';
import { getOpenReviewPromptCardHeight, showReviewPromptCard } from '../src/content/ui/reviewPromptCard';
import { CloudSyncStatus, createDefaultSyncStatus } from '../src/shared/sync';
import type { Project, RuntimeState } from '../src/shared/types';
import {
  addElement,
  createDomFixture,
  FixtureButtonElement,
  FixtureEvent,
  FixtureInputElement,
  FixtureKeyboardEvent,
  FixtureMouseEvent,
  FixtureShadowRoot,
  restoreDomGlobals
} from './helpers/domFixture';

const cleanups: (() => void)[] = [];

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  restoreDomGlobals();
});

function createOverlayFixture() {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const overlayHost = addElement(dom.body, 'div', { id: 'gemini-projects-overlay' });
  const overlayShadow = overlayHost.attachShadow({ mode: 'open' });
  const layer = ensureOverlayLayer(overlayShadow as unknown as ShadowRoot);
  const controller = new AbortController();
  cleanups.push(() => controller.abort());
  return {
    dom,
    overlayHost,
    overlayShadow: overlayShadow as FixtureShadowRoot,
    layer,
    signal: controller.signal
  };
}

test('panelStyles and overlayStyles preserve host IDs, CSS variables, and 190ms/180ms transition contracts', () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const panelHost = addElement(dom.body, 'div', { id: 'gemini-projects-host' });
  const overlayHost = addElement(dom.body, 'div', { id: 'gemini-projects-overlay' });
  const panelShadow = panelHost.attachShadow({ mode: 'open' });
  const overlayShadow = overlayHost.attachShadow({ mode: 'open' });

  const panelRoot = ensurePanelRoot(panelShadow as unknown as ShadowRoot);
  const overlayLayer = ensureOverlayLayer(overlayShadow as unknown as ShadowRoot);

  assert.equal(panelRoot.id, 'gp-panel-root');
  assert.equal(overlayLayer.id, 'gp-overlay-layer');
  assert.equal(PANEL_COLLAPSE_ANIMATION_MS, 190);
  assert.equal(PROJECT_COLLAPSE_ANIMATION_MS, 180);
  assert.ok(PANEL_STYLES_CSS.includes('190ms'));
  assert.ok(PANEL_STYLES_CSS.includes('180ms'));
  assert.ok(OVERLAY_STYLES_CSS.includes('.gp-modal-backdrop'));
  assert.ok(OVERLAY_STYLES_CSS.includes('.gp-section-menu'));
  assert.ok(OVERLAY_STYLES_CSS.includes('.gp-toast'));
});

test('projectModal distinguishes mouse vs keyboard template clicks and protects dirty name input', async () => {
  const { overlayShadow, layer, signal } = createOverlayFixture();
  const savedProjects: { project: Project; editing: boolean }[] = [];

  const modal = createProjectModal(layer, signal, {
    onSaveProject: async (project, editing) => {
      savedProjects.push({ project, editing });
    }
  });

  modal.openCreate();
  assert.equal(modal.isOpen(), true);

  const input = modal.element.querySelector<FixtureInputElement>('[data-gp-name-input]')!;
  const confirm = modal.element.querySelector<FixtureButtonElement>('[data-gp-action="confirm"]')!;
  const codingChip = modal.element.querySelector<FixtureButtonElement>('[data-gp-template="coding"]')!;
  const writingChip = modal.element.querySelector<FixtureButtonElement>('[data-gp-template="writing"]')!;
  const travelChip = modal.element.querySelector<FixtureButtonElement>('[data-gp-template="travel"]')!;

  // 1. Keyboard activation (detail === 0) on template chip fills template name while keeping focus on the chip
  codingChip.focus();
  assert.equal(overlayShadow.activeElement, codingChip);
  codingChip.dispatchEvent(new FixtureMouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
  assert.equal(input.value, 'Coding');
  assert.equal(confirm.disabled, false);
  assert.equal(overlayShadow.activeElement, codingChip);
  assert.equal(codingChip.getAttribute('aria-pressed'), 'true');

  // 2. Mouse click (detail === 1) on another template chip updates template name, focuses input, and selects text
  writingChip.click();
  assert.equal(input.value, 'Writing');
  assert.equal(overlayShadow.activeElement, input);
  assert.equal(input.selectionStart, 0);
  assert.equal(input.selectionEnd, 'Writing'.length);
  assert.equal(writingChip.getAttribute('aria-pressed'), 'true');
  assert.equal(codingChip.getAttribute('aria-pressed'), 'false');

  // 3. Once user types a custom name (inputDirty), clicking another template updates icon without overwriting name
  input.value = 'Custom Architecture';
  input.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  travelChip.click();
  assert.equal(input.value, 'Custom Architecture');
  assert.equal(travelChip.getAttribute('aria-pressed'), 'true');

  confirm.click();
  await flushMicrotasks();
  assert.equal(modal.isOpen(), false);
  assert.equal(savedProjects.length, 1);
  assert.equal(savedProjects[0].project.name, 'Custom Architecture');
  assert.equal(savedProjects[0].project.icon, 'travel');
  assert.equal(savedProjects[0].editing, false);
});

test('projectModal switches duotone/outline/solid icon styles and multicolor/adaptive/hex palettes accurately', async () => {
  const { layer, signal } = createOverlayFixture();
  const saved: Project[] = [];

  const modal = createProjectModal(layer, signal, {
    onSaveProject: async (project) => {
      saved.push(project);
    }
  });

  modal.openCreate();
  const input = modal.element.querySelector<FixtureInputElement>('[data-gp-name-input]')!;
  const confirm = modal.element.querySelector<FixtureButtonElement>('[data-gp-action="confirm"]')!;
  const iconPreview = modal.element.querySelector('[data-gp-current-icon]')!;
  const codingChip = modal.element.querySelector<FixtureButtonElement>('[data-gp-template="coding"]')!;

  // Default opens in duotone + multicolor palette
  assert.equal(modal.element.hasAttribute('data-gp-icon-palette'), true);
  assert.match(codingChip.innerHTML, /data-gp-icon-style="duotone"/);
  assert.match(iconPreview.innerHTML, /data-gp-icon-style="duotone"/);

  // Switch to outline style
  const outlineRadio = modal.element.querySelector<FixtureInputElement>('input[name="gp-project-icon-style"][value="outline"]')!;
  outlineRadio.click();
  assert.equal(outlineRadio.checked, true);
  assert.match(codingChip.innerHTML, /data-gp-icon-style="outline"/);
  assert.match(iconPreview.innerHTML, /data-gp-icon-style="outline"/);

  // Switch to solid style
  const solidRadio = modal.element.querySelector<FixtureInputElement>('input[name="gp-project-icon-style"][value="solid"]')!;
  solidRadio.click();
  assert.equal(solidRadio.checked, true);
  assert.match(codingChip.innerHTML, /data-gp-icon-style="solid"/);
  assert.match(iconPreview.innerHTML, /data-gp-icon-style="solid"/);

  // Select adaptive color
  const adaptiveDot = modal.element.querySelector<FixtureButtonElement>(`[data-gp-color="${ADAPTIVE_PROJECT_COLOR}"]`)!;
  adaptiveDot.click();
  assert.equal(modal.element.hasAttribute('data-gp-icon-palette'), false);
  assert.equal(adaptiveDot.getAttribute('aria-pressed'), 'true');

  input.value = 'Styled Folder';
  input.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  codingChip.click();
  confirm.click();
  await flushMicrotasks();

  assert.equal(saved.length, 1);
  assert.equal(saved[0].icon, 'coding');
  assert.equal(saved[0].iconStyle, 'solid');
  assert.equal(saved[0].color, ADAPTIVE_PROJECT_COLOR);
  assert.equal(saved[0].useIconPalette, undefined);
});

test('projectModal locks controls while saving and retains full draft + assignConversationId when save fails', async () => {
  const { dom, overlayShadow, layer, signal } = createOverlayFixture();
  const openerBtn = addElement(dom.body, 'button', { type: 'button' }, 'New Project');

  let rejectFirstSave: ((reason?: unknown) => void) | null = null;
  let shouldPauseFirstSave = true;
  const attempts: Project[] = [];
  const onSavedCalls: { project: Project; editing: boolean; assignChatId: string | null }[] = [];

  const modal = createProjectModal(layer, signal, {
    resolveReturnFocus: () => openerBtn as unknown as HTMLElement,
    onSaveProject: (project) => {
      attempts.push(project);
      if (shouldPauseFirstSave) {
        shouldPauseFirstSave = false;
        return new Promise<void>((_, reject) => {
          rejectFirstSave = reject;
        });
      }
      return Promise.resolve();
    },
    onSaved: (project, editing, assignChatId) => {
      onSavedCalls.push({ project, editing, assignChatId });
    }
  });

  modal.openCreate({ assignConversationId: 'conv-draft-99' });
  const dialog = modal.element.querySelector('.gp-modal')!;
  const input = modal.element.querySelector<FixtureInputElement>('[data-gp-name-input]')!;
  const confirm = modal.element.querySelector<FixtureButtonElement>('[data-gp-action="confirm"]')!;
  const statusEl = modal.element.querySelector('[data-gp-form-status]')!;
  const outlineRadio = modal.element.querySelector<FixtureInputElement>('input[name="gp-project-icon-style"][value="outline"]')!;
  const investingChip = modal.element.querySelector<FixtureButtonElement>('[data-gp-template="investing"]')!;

  outlineRadio.click();
  investingChip.click();
  input.value = 'Q4 Budget';
  input.dispatchEvent(new FixtureEvent('input', { bubbles: true }));

  // Submit -> enters busy state
  confirm.click();
  assert.equal(modal.isSaving(), true);
  assert.equal(dialog.getAttribute('aria-busy'), 'true');
  assert.equal(confirm.textContent, 'Saving…');
  assert.equal(input.disabled, true);
  assert.equal(confirm.disabled, true);

  // Escape and close() must be ignored while saving is in flight
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  modal.close();
  assert.equal(modal.isOpen(), true);

  // Reject first save -> restores enabled controls, keeps draft + draftId + pending assignConversationId
  rejectFirstSave?.(new Error('Disk quota exceeded'));
  await flushMicrotasks();

  assert.equal(modal.isSaving(), false);
  assert.equal(modal.isOpen(), true);
  assert.equal(dialog.getAttribute('aria-busy'), 'false');
  assert.equal(confirm.textContent, 'Done');
  assert.equal(input.disabled, false);
  assert.equal(confirm.disabled, false);
  assert.equal(input.value, 'Q4 Budget');
  assert.equal(outlineRadio.checked, true);
  assert.equal(investingChip.getAttribute('aria-pressed'), 'true');
  assert.equal(statusEl.textContent, 'Could not save this project. Your changes are still here. Please try again.');
  assert.equal(overlayShadow.activeElement, input);

  // Press Enter inside input to retry save -> reuses identical draftId and completes assignConversationId callback
  input.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await flushMicrotasks();

  assert.equal(modal.isOpen(), false);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].id, attempts[1].id);
  assert.equal(onSavedCalls.length, 1);
  assert.equal(onSavedCalls[0].assignChatId, 'conv-draft-99');
  assert.equal(onSavedCalls[0].project.name, 'Q4 Budget');
  assert.equal(dom.document.activeElement, openerBtn);
});

test('sectionMenu preserves keyboard focus inside the menu across Drive header replacement, busy states, and sync errors', async () => {
  const { dom, overlayShadow, layer, signal } = createOverlayFixture();
  const anchor = addElement(dom.body, 'button', { type: 'button', 'aria-expanded': 'false' }, 'Options') as FixtureButtonElement;

  let status: CloudSyncStatus = {
    ...createDefaultSyncStatus(),
    available: true,
    enabled: false,
    state: 'disabled'
  };
  let returnFocusCalls = 0;
  let rejectSyncNow: ((error: unknown) => void) | null = null;
  const syncErrors: unknown[] = [];

  const sectionMenu = createSectionMenu(layer, signal);
  sectionMenu.open(anchor as unknown as HTMLButtonElement, status, {
    openedByKeyboard: true,
    onReturnFocus: () => {
      returnFocusCalls += 1;
      anchor.focus();
    },
    onSyncNow: () => new Promise<void>((_, reject) => {
      rejectSyncNow = reject;
    }),
    onConnectGoogleDrive: async () => {},
    onDisconnectGoogleDrive: async () => {},
    onSyncError: (err) => syncErrors.push(err),
    onBackup: () => {},
    onRestore: () => {},
    getIconMotionEnabled: () => true,
    onToggleIconMotion: () => {},
    getResponseFoldingEnabled: () => true,
    onToggleResponseFolding: () => {}
  });

  // 1. Opened by keyboard -> automatically focuses first enabled visible button (connect-drive header)
  const connectBtn = sectionMenu.element.querySelector<FixtureButtonElement>('[data-gp-section-action="connect-drive"]')!;
  assert.equal(overlayShadow.activeElement, connectBtn);

  // 2. External status transitions to connected/idle -> clickable <button.gp-sync-row> is replaced by <div.gp-sync-header>,
  //    focus must stay inside sectionMenu (falling back to menu root) rather than escaping to document.body!
  status = {
    ...status,
    enabled: true,
    state: 'idle',
    lastSyncedAt: 1_700_000_000_000
  };
  sectionMenu.update(status);
  assert.equal(sectionMenu.element.querySelector('[data-gp-section-action="connect-drive"]'), null);
  assert.ok(sectionMenu.element.querySelector('.gp-sync-header'));
  assert.equal(overlayShadow.activeElement, sectionMenu.element);

  // ArrowDown from menu container moves cleanly to first visible item
  sectionMenu.element.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  const helpBtn = sectionMenu.element.querySelector<FixtureButtonElement>('[data-gp-section-action="toggle-sync-help"]')!;
  assert.equal(overlayShadow.activeElement, helpBtn);

  // 3. Move focus to Icon motion toggle -> external status jump to auth_expired preserves exact focus on Icon motion
  const iconMotionBtn = sectionMenu.element.querySelector<FixtureButtonElement>('[data-gp-section-action="toggle-icon-motion"]')!;
  iconMotionBtn.focus();
  assert.equal(overlayShadow.activeElement, iconMotionBtn);
  sectionMenu.update({ ...status, state: 'auth_expired', lastError: 'Expired' });
  assert.equal(overlayShadow.activeElement, iconMotionBtn);

  // 4. Switch back to idle, focus Sync now, and trigger a failing sync:
  //    while busy, Sync now is disabled so focus parks on menu container; on failure, focus restores back to Sync now!
  sectionMenu.update(status);
  const syncNowBtn = sectionMenu.element.querySelector<FixtureButtonElement>('[data-gp-section-action="sync-now"]')!;
  syncNowBtn.focus();
  assert.equal(overlayShadow.activeElement, syncNowBtn);

  syncNowBtn.click();
  assert.equal(syncNowBtn.disabled, true);
  assert.equal(overlayShadow.activeElement, sectionMenu.element);

  rejectSyncNow?.(new Error('Network timeout'));
  await flushMicrotasks();

  assert.equal(sectionMenu.isOpen(), true);
  assert.equal(syncErrors.length, 1);
  assert.equal(syncNowBtn.disabled, false);
  assert.equal(overlayShadow.activeElement, syncNowBtn);

  // 5. Pressing Escape from restored button closes menu and invokes onReturnFocus
  syncNowBtn.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(sectionMenu.isOpen(), false);
  assert.equal(returnFocusCalls, 1);
  assert.equal(dom.document.activeElement, anchor);
});

test('toast computes bottom offset exclusively via injected getBottomObstacleHeight callback and reviewPromptCard exposes open height', async () => {
  const { dom, layer } = createOverlayFixture();
  let obstacleHeight = 0;

  const toast = createToast(layer, {
    getBottomObstacleHeight: () => obstacleHeight
  });
  const toastEl = layer.querySelector('.gp-toast')!;

  toast.show('Saved locally');
  assert.equal(toastEl.style.getPropertyValue('bottom'), '');

  obstacleHeight = 148;
  toast.show('Avoiding bottom card');
  assert.equal(toastEl.style.getPropertyValue('bottom'), '180px');

  // Clamps within viewport height when obstacle is taller than viewport
  dom.window.innerHeight = 300;
  obstacleHeight = 400;
  toast.show('Clamped offset');
  assert.equal(toastEl.style.getPropertyValue('bottom'), '236px');
  toast.hide();

  // Verify getOpenReviewPromptCardHeight helper tracks live review card open/dismiss state
  assert.equal(getOpenReviewPromptCardHeight(), 0);
  const closeCard = showReviewPromptCard({
    onRate: () => {},
    onFeedback: () => {},
    onDismiss: () => {}
  });
  const reviewHost = dom.document.getElementById('gp-review-prompt-host')!;
  const reviewCard = reviewHost.shadowRoot!.querySelector('.gp-review-card')!;
  reviewCard.setBoundingClientRect({ left: 800, top: 700, width: 400, height: 156 });
  // Before requestAnimationFrame sets data-open="true", height reports 0
  assert.equal(getOpenReviewPromptCardHeight(), 0);

  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(getOpenReviewPromptCardHeight(), 156);

  closeCard();
  assert.equal(getOpenReviewPromptCardHeight(), 0);
});

test('createProjectsPanel accepts grouped delegate options (projectActions, chatActions, syncActions, preferenceActions)', () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const panelHost = addElement(dom.body, 'div', { id: 'gemini-projects-host' });
  const overlayHost = addElement(dom.body, 'div', { id: 'gemini-projects-overlay' });
  const panelShadow = panelHost.attachShadow({ mode: 'open' });
  const overlayShadow = overlayHost.attachShadow({ mode: 'open' });

  let collapseToggledTo: boolean | null = null;
  const panel = createProjectsPanel({
    shadow: panelShadow as unknown as ShadowRoot,
    overlayShadow: overlayShadow as unknown as ShadowRoot,
    getToastBottomObstacleHeight: () => 96,
    projectActions: {
      onSaveProject: async () => {},
      onToggleProjectPin: async () => {},
      onToggleProjectExpand: () => {},
      onDeleteProject: () => {}
    },
    chatActions: {
      onRemoveChatFromProject: async () => {},
      onMoveChatToProject: async () => {},
      onUndoMoveChat: async () => {},
      canRunNativeChatAction: () => false,
      onNativeChatAction: async () => false
    },
    syncActions: {
      getSyncStatus: () => createDefaultSyncStatus(),
      onSyncNow: async () => createDefaultSyncStatus(),
      onConnectGoogleDrive: async () => createDefaultSyncStatus(),
      onDisconnectGoogleDrive: async () => createDefaultSyncStatus()
    },
    preferenceActions: {
      onToggleCollapse: (collapsed) => {
        collapseToggledTo = collapsed;
      },
      onToggleIconMotion: () => {},
      getResponseFoldingEnabled: () => true,
      onToggleResponseFolding: () => {}
    }
  });
  cleanups.push(() => panel.destroy());

  const state: RuntimeState = {
    projects: [],
    chatIndex: new Map(),
    expandedProjectIds: new Set(),
    nativeConversationIds: new Set(),
    unreadConversationIds: new Set(),
    activeConversationId: null,
    uiPrefs: { projectsCollapsed: false }
  };
  panel.render(state);
  panelShadow.querySelector('[data-gp-action="toggle-section"]')!.click();
  assert.equal(collapseToggledTo, true);

  panel.showToast('Grouped delegate toast');
  assert.equal(overlayShadow.querySelector('.gp-toast')!.style.getPropertyValue('bottom'), '128px');
});
