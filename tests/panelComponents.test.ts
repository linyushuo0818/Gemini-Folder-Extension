import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTIVE_PROJECT_COLOR } from '../src/content/ui/icons';
import { ensureOverlayLayer, OVERLAY_STYLES_CSS } from '../src/content/ui/panel/overlayStyles';
import { CHAT_EXIT_ANIMATION_MS, ensurePanelRoot, PANEL_COLLAPSE_ANIMATION_MS, PANEL_STYLES_CSS, PROJECT_COLLAPSE_ANIMATION_MS } from '../src/content/ui/panel/panelStyles';
import { createProjectModal } from '../src/content/ui/panel/projectModal';
import { createSectionMenu } from '../src/content/ui/panel/sectionMenu';
import { createToast } from '../src/content/ui/panel/toast';
import { createProjectsPanel } from '../src/content/ui/projectsPanel';
import { getOpenReviewPromptCardHeight, showReviewPromptCard } from '../src/content/ui/reviewPromptCard';
import { CloudSyncStatus, createDefaultSyncStatus } from '../src/shared/sync';
import type { ChatRef, Project, RuntimeState } from '../src/shared/types';
import {
  addElement,
  createDomFixture,
  FixtureButtonElement,
  FixtureElement,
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
  modal.element.querySelector('.gp-color-picker')!.click();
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
  assert.equal(confirm.getAttribute('aria-label'), 'Saving…');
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
  assert.equal(confirm.getAttribute('aria-label'), 'Done');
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

function createTransitionEndEvent(propertyName: string): FixtureEvent {
  const event = new FixtureEvent('transitionend', { propertyName });
  (event as FixtureEvent & { propertyName: string }).propertyName = propertyName;
  return event;
}

function makeProject(id: string, name: string, sortIndex = 0): Project {
  return {
    id,
    name,
    icon: 'coding',
    iconStyle: 'duotone',
    createdAt: 1_000,
    updatedAt: 1_000,
    sortIndex
  };
}

function makeChat(conversationId: string, projectId: string, updatedAt: number, title = `Chat ${conversationId}`): ChatRef {
  return {
    conversationId,
    title,
    projectId,
    updatedAt,
    lastUrl: `/app/${conversationId}`
  };
}

function makePanelState(
  projects: Project[],
  chats: ChatRef[],
  expandedIds: string[] = ['p1']
): RuntimeState {
  return {
    projects,
    chatIndex: new Map(chats.map((chat) => [chat.conversationId, chat])),
    expandedProjectIds: new Set(expandedIds),
    nativeConversationIds: new Set(),
    unreadConversationIds: new Set(),
    activeConversationId: null,
    uiPrefs: { projectsCollapsed: false }
  };
}

function createChatExitHarness(options: { reducedMotion?: boolean } = {}) {
  const dom = createDomFixture({ lang: 'en', reducedMotion: options.reducedMotion ?? false });
  const panelHost = addElement(dom.body, 'div', { id: 'gemini-projects-host' });
  const overlayHost = addElement(dom.body, 'div', { id: 'gemini-projects-overlay' });
  const panelShadow = panelHost.attachShadow({ mode: 'open' }) as FixtureShadowRoot;
  const overlayShadow = overlayHost.attachShadow({ mode: 'open' }) as FixtureShadowRoot;
  const openedChats: { conversationId: string; fallbackHref: string }[] = [];

  const panel = createProjectsPanel({
    shadow: panelShadow as unknown as ShadowRoot,
    overlayShadow: overlayShadow as unknown as ShadowRoot,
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
      onNativeChatAction: async () => false,
      onOpenChat: (conversationId, fallbackHref) => {
        openedChats.push({ conversationId, fallbackHref });
      }
    },
    syncActions: {
      getSyncStatus: () => createDefaultSyncStatus(),
      onSyncNow: async () => createDefaultSyncStatus(),
      onConnectGoogleDrive: async () => createDefaultSyncStatus(),
      onDisconnectGoogleDrive: async () => createDefaultSyncStatus()
    },
    preferenceActions: {
      onToggleCollapse: () => {},
      onToggleIconMotion: () => {},
      getResponseFoldingEnabled: () => true,
      onToggleResponseFolding: () => {}
    }
  });
  cleanups.push(() => panel.destroy());

  return {
    dom,
    panelShadow,
    overlayShadow,
    panel,
    openedChats,
    getChatRows: (projectId = 'p1') =>
      panelShadow.querySelectorAll<FixtureElement>(
        `.gp-project[data-gp-project-id="${projectId}"] .gp-project-chats .gp-chat-row`
      ),
    getChatIds: (projectId = 'p1') =>
      panelShadow
        .querySelectorAll<FixtureElement>(`.gp-project[data-gp-project-id="${projectId}"] .gp-project-chats .gp-chat-row`)
        .map((row) => row.getAttribute('data-gp-chat-id'))
  };
}

test('panelStyles defines 180ms chat row exit contract, pointer-events isolation, and reduced-motion/instant overrides', () => {
  assert.equal(CHAT_EXIT_ANIMATION_MS, 180);
  assert.match(PANEL_STYLES_CSS, /\.gp-chat-row\.gp-chat-exiting\s*\{[\s\S]*pointer-events:\s*none;[\s\S]*height\s+180ms\s+var\(--gp-motion-ease\)/);
  assert.match(PANEL_STYLES_CSS, /\.gp-chat-row\.gp-chat-exiting\s*\*\s*\{[\s\S]*pointer-events:\s*none;/);
  assert.match(PANEL_STYLES_CSS, /\[data-gp-motion-instant\]\s+\.gp-chat-row\.gp-chat-exiting\s*\{[^}]*transition:\s*none\s*!important;\s*animation:\s*none\s*!important;/);
  assert.match(PANEL_STYLES_CSS, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.gp-chat-row\.gp-chat-exiting\s*\{\s*transition:\s*none;\s*animation:\s*none;/);
});

test('incremental diff animates removed chat exit in place without rebuilding project or blocking interaction on siblings, even after global keydown', () => {
  const { dom, panelShadow, panel, openedChats, getChatIds } = createChatExitHarness({ reducedMotion: false });
  const project = makeProject('p1', 'Alpha');
  const c1 = makeChat('c1', 'p1', 300, 'First');
  const c2 = makeChat('c2', 'p1', 200, 'Second');
  const c3 = makeChat('c3', 'p1', 100, 'Third');

  panel.render(makePanelState([project], [c1, c2, c3]));
  assert.deepEqual(getChatIds(), ['c1', 'c2', 'c3']);

  // Typing in composer sets motion keyboardInput = true and must not block passive row exit animation
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'a', bubbles: true }));

  const projectEl = panelShadow.querySelector<FixtureElement>('.gp-project[data-gp-project-id="p1"]')!;
  const c1El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c1"]')!;
  const c2El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c2"]')!;
  const c3El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c3"]')!;

  const nextState = makePanelState([project], [c1, c3]);
  panel.render(nextState);

  assert.equal(panelShadow.querySelector('.gp-project[data-gp-project-id="p1"]'), projectEl);
  assert.equal(panelShadow.querySelector('[data-gp-chat-id="c1"]'), c1El);
  assert.equal(panelShadow.querySelector('[data-gp-chat-id="c3"]'), c3El);
  assert.equal(projectEl.querySelector('.gp-project-count')?.textContent, '2');

  assert.deepEqual(getChatIds(), ['c1', 'c2', 'c3']);
  assert.equal(c2El.previousElementSibling, c1El);
  assert.equal(c2El.nextElementSibling, c3El);
  assert.equal(c2El.classList.contains('gp-chat-exiting'), true);
  assert.equal(c2El.getAttribute('data-gp-chat-exiting'), 'true');
  assert.equal(c2El.getAttribute('aria-hidden'), 'true');
  assert.equal(c2El.inert, true);
  assert.equal(c2El.getAttribute('draggable'), 'false');

  // Re-rendering the same state must not interrupt the exiting row
  panel.render(nextState);
  assert.equal(c2El.isConnected, true);
  assert.equal(c2El.getAttribute('data-gp-chat-exiting'), 'true');
  assert.equal(c2El.classList.contains('gp-chat-exiting'), true);

  // Clicking the exiting row, its link, or its kebab button must be ignored
  c2El.click();
  c2El.querySelector<FixtureElement>('.gp-chat-link')!.click();
  c2El.querySelector<FixtureButtonElement>('[data-gp-action="chat-menu"]')!.click();
  assert.equal(openedChats.length, 0);
  assert.equal(panel.hasActiveOverlay(), false);

  // Non-height transitionend keeps row until height transition completes
  c2El.dispatchEvent(createTransitionEndEvent('opacity'));
  assert.equal(c2El.isConnected, true);

  c2El.dispatchEvent(createTransitionEndEvent('height'));
  assert.equal(c2El.isConnected, false);
  assert.deepEqual(getChatIds(), ['c1', 'c3']);
});

test('fallback timer removes exiting chat row when transitionend never fires, and undo re-insertion cancels timer and reuses DOM node', async () => {
  // 1. Fallback timer cleanup
  {
    const { panelShadow, panel, getChatIds } = createChatExitHarness({ reducedMotion: false });
    const project = makeProject('p1', 'Alpha');
    const c1 = makeChat('c1', 'p1', 300);
    const c2 = makeChat('c2', 'p1', 200);
    const c3 = makeChat('c3', 'p1', 100);

    panel.render(makePanelState([project], [c1, c2, c3]));
    const c2El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c2"]')!;

    panel.render(makePanelState([project], [c1, c3]));
    assert.equal(c2El.getAttribute('data-gp-chat-exiting'), 'true');

    await new Promise((resolve) => setTimeout(resolve, CHAT_EXIT_ANIMATION_MS + 70));
    assert.equal(c2El.isConnected, false);
    assert.deepEqual(getChatIds(), ['c1', 'c3']);
  }

  // 2. Undo re-insertion while exiting restores original node and cancels old fallback timer
  {
    const { panelShadow, panel, getChatIds } = createChatExitHarness({ reducedMotion: false });
    const project = makeProject('p1', 'Alpha');
    const c1 = makeChat('c1', 'p1', 300);
    const c2 = makeChat('c2', 'p1', 200);
    const c3 = makeChat('c3', 'p1', 100);

    panel.render(makePanelState([project], [c1, c2, c3]));
    const c2El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c2"]')!;

    panel.render(makePanelState([project], [c1, c3]));
    assert.equal(c2El.getAttribute('data-gp-chat-exiting'), 'true');

    panel.render(makePanelState([project], [c1, c2, c3]));
    const c2Matches = panelShadow.querySelectorAll<FixtureElement>('[data-gp-chat-id="c2"]');
    assert.equal(c2Matches.length, 1);
    assert.equal(c2Matches[0], c2El);
    assert.equal(c2El.classList.contains('gp-chat-exiting'), false);
    assert.equal(c2El.hasAttribute('data-gp-chat-exiting'), false);
    assert.equal(c2El.hasAttribute('aria-hidden'), false);
    assert.equal(c2El.inert, false);
    assert.equal(c2El.getAttribute('draggable'), 'true');
    assert.equal(panelShadow.querySelector('.gp-project-count')?.textContent, '3');
    assert.deepEqual(getChatIds(), ['c1', 'c2', 'c3']);

    await new Promise((resolve) => setTimeout(resolve, CHAT_EXIT_ANIMATION_MS + 70));
    assert.equal(c2El.isConnected, true);
    assert.equal(panelShadow.querySelectorAll('[data-gp-chat-id="c2"]').length, 1);
    assert.deepEqual(getChatIds(), ['c1', 'c2', 'c3']);
  }
});

test('removing last chat transitions smoothly to empty state after exit and guards against mid-exit insertion', () => {
  // 1. Last chat removal defers .gp-chat-empty until exit transition finishes
  {
    const { panelShadow, panel } = createChatExitHarness({ reducedMotion: false });
    const project = makeProject('p1', 'Alpha');
    const c1 = makeChat('c1', 'p1', 300);

    panel.render(makePanelState([project], [c1]));
    const c1El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c1"]')!;
    assert.equal(panelShadow.querySelector('.gp-project-count')?.textContent, '1');

    panel.render(makePanelState([project], []));
    assert.equal(panelShadow.querySelector('.gp-project-count'), null);
    assert.equal(c1El.isConnected, true);
    assert.equal(c1El.getAttribute('data-gp-chat-exiting'), 'true');
    assert.equal(panelShadow.querySelector('.gp-chat-empty'), null);

    c1El.dispatchEvent(createTransitionEndEvent('height'));
    assert.equal(c1El.isConnected, false);
    assert.equal(panelShadow.querySelector('.gp-chat-empty')?.textContent, 'No chats yet');
  }

  // 2. Inserting a new chat while last chat is exiting prevents stale .gp-chat-empty insertion
  {
    const { panelShadow, panel, getChatIds } = createChatExitHarness({ reducedMotion: false });
    const project = makeProject('p1', 'Alpha');
    const c1 = makeChat('c1', 'p1', 300);
    const cNew = makeChat('c-new', 'p1', 400, 'Fresh');

    panel.render(makePanelState([project], [c1]));
    const c1El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c1"]')!;

    panel.render(makePanelState([project], []));
    assert.equal(c1El.getAttribute('data-gp-chat-exiting'), 'true');
    assert.equal(panelShadow.querySelector('.gp-chat-empty'), null);

    panel.render(makePanelState([project], [cNew]));
    assert.deepEqual(getChatIds(), ['c1', 'c-new']);
    assert.equal(c1El.getAttribute('data-gp-chat-exiting'), 'true');

    c1El.dispatchEvent(createTransitionEndEvent('height'));
    assert.equal(c1El.isConnected, false);
    assert.deepEqual(getChatIds(), ['c-new']);
    assert.equal(panelShadow.querySelector('.gp-chat-empty'), null);
  }
});

test('chat exit coordinates with chatMenu.reconcile(), project collapse, and prefers-reduced-motion: reduce', async () => {
  // 1. Removing a chat with open chatMenu closes the menu while keeping row exit animation
  {
    const { panelShadow, overlayShadow, panel } = createChatExitHarness({ reducedMotion: false });
    const project = makeProject('p1', 'Alpha');
    const c1 = makeChat('c1', 'p1', 300);
    const c2 = makeChat('c2', 'p1', 200);
    const c3 = makeChat('c3', 'p1', 100);

    panel.render(makePanelState([project], [c1, c2, c3]));
    const c2El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c2"]')!;
    const kebab = c2El.querySelector<FixtureButtonElement>('[data-gp-action="chat-menu"]')!;

    kebab.click();
    assert.equal(panel.hasActiveOverlay(), true);
    assert.equal(overlayShadow.querySelector('.gp-chat-menu')?.getAttribute('data-gp-motion-state'), 'open');

    panel.render(makePanelState([project], [c1, c3]));
    assert.equal(panel.hasActiveOverlay(), false);
    assert.equal(overlayShadow.querySelector('.gp-chat-menu')?.getAttribute('data-gp-motion-state'), 'closed');
    assert.equal(c2El.isConnected, true);
    assert.equal(c2El.getAttribute('data-gp-chat-exiting'), 'true');
    assert.equal(c2El.classList.contains('gp-chat-exiting'), true);
  }

  // 2. Collapsing project during chat exit preserves height until collapse completes and clears cleanly without stale empty state
  {
    const { panelShadow, panel, getChatIds } = createChatExitHarness({ reducedMotion: false });
    const project = makeProject('p1', 'Alpha');
    const c1 = makeChat('c1', 'p1', 300);

    panel.render(makePanelState([project], [c1], ['p1']));
    const c1El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c1"]')!;

    panel.render(makePanelState([project], [], ['p1']));
    assert.equal(c1El.getAttribute('data-gp-chat-exiting'), 'true');

    panel.render(makePanelState([project], [], []));
    const collapseEl = panelShadow.querySelector<FixtureElement>('.gp-project-collapse')!;
    assert.equal(collapseEl.inert, true);
    assert.equal(collapseEl.classList.contains('collapsed'), true);

    c1El.dispatchEvent(createTransitionEndEvent('height'));
    assert.equal(panelShadow.querySelector('.gp-chat-empty'), null);

    await new Promise((resolve) => setTimeout(resolve, PROJECT_COLLAPSE_ANIMATION_MS + 40));
    assert.deepEqual(getChatIds(), []);
    assert.equal(panelShadow.querySelector('.gp-chat-empty'), null);
  }

  // 3. prefers-reduced-motion: reduce removes chat rows synchronously without exiting state
  {
    const { panelShadow, panel, getChatIds } = createChatExitHarness({ reducedMotion: true });
    const project = makeProject('p1', 'Alpha');
    const c1 = makeChat('c1', 'p1', 300);
    const c2 = makeChat('c2', 'p1', 200);

    panel.render(makePanelState([project], [c1, c2]));
    const c1El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c1"]')!;
    const c2El = panelShadow.querySelector<FixtureElement>('[data-gp-chat-id="c2"]')!;

    panel.render(makePanelState([project], [c1]));
    assert.equal(c2El.isConnected, false);
    assert.equal(panelShadow.querySelector('[data-gp-chat-exiting]'), null);
    assert.deepEqual(getChatIds(), ['c1']);

    panel.render(makePanelState([project], []));
    assert.equal(c1El.isConnected, false);
    assert.equal(panelShadow.querySelector('[data-gp-chat-exiting]'), null);
    assert.equal(panelShadow.querySelector('.gp-chat-empty')?.textContent, 'No chats yet');
  }
});
