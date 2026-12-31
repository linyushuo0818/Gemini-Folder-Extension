import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundService } from '../src/background/service';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { createProjectsPanel } from '../src/content/ui/projectsPanel';
import { CloudSyncStatus, createDefaultSyncStatus } from '../src/shared/sync';
import type { ChatRef, Project, RuntimeState, StoredState } from '../src/shared/types';
import type { NativeChatAction } from '../src/content/dom/nativeChatActions';
import {
  addElement,
  createDomFixture,
  FakeMutationObserver,
  FakeResizeObserver,
  FixtureButtonElement,
  FixtureElement,
  FixtureEvent,
  FixtureInputElement,
  FixtureKeyboardEvent,
  FixtureShadowRoot,
  restoreDomGlobals
} from './helpers/domFixture';

function cloneJson<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

class InMemoryStorageArea implements StorageAreaLike {
  readonly data: Record<string, unknown> = {};

  async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
    if (keys === undefined || keys === null) return cloneJson(this.data);
    if (typeof keys === 'string') {
      return Object.hasOwn(this.data, keys) ? { [keys]: cloneJson(this.data[keys]) } : {};
    }
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (Object.hasOwn(this.data, k)) out[k] = cloneJson(this.data[k]);
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, def] of Object.entries(keys)) {
      out[k] = Object.hasOwn(this.data, k) ? cloneJson(this.data[k]) : cloneJson(def);
    }
    return out;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(items)) {
      this.data[k] = cloneJson(v);
    }
  }

  async remove(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      delete this.data[k];
    }
  }
}

interface PanelHarnessOptions {
  failNextProjectSave?: boolean;
}

async function createPanelHarness(options: PanelHarnessOptions = {}) {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const local = new InMemoryStorageArea();
  let nowClock = 1_700_000_000_000;
  let idSeq = 1;
  const rawService = createBackgroundService({
    local,
    now: () => {
      nowClock += 10;
      return nowClock;
    },
    randomUUID: () => `uuid-${idSeq++}`
  });
  const service = {
    ...rawService,
    handleMessage: (msg: Parameters<typeof rawService.handleMessage>[0]) =>
      rawService.handleMessage(
        'detectedEmail' in msg && msg.detectedEmail
          ? msg
          : ({ ...msg, detectedEmail: 'panel-user@example.com' } as Parameters<typeof rawService.handleMessage>[0])
      )
  };

  const panelHost = addElement(dom.body, 'div', { id: 'gemini-projects-host' });
  const overlayHost = addElement(dom.body, 'div', { id: 'gemini-projects-overlay' });
  const panelShadow = panelHost.attachShadow({ mode: 'open' });
  const overlayShadow = overlayHost.attachShadow({ mode: 'open' });

  const expandedProjectIds = new Set<string>();
  const nativeConversationIds = new Set<string>();
  const unreadConversationIds = new Set<string>();
  let activeConversationId: string | null = null;
  let responseFoldingEnabled = true;
  let syncStatus: CloudSyncStatus = {
    ...createDefaultSyncStatus(),
    available: true
  };
  let failNextSave = options.failNextProjectSave ?? false;
  const nativeActionCalls: { conversationId: string; action: NativeChatAction }[] = [];
  const pendingNewChatCalls: string[] = [];
  let cancelPendingCalls = 0;

  function toRuntimeState(stored: StoredState): RuntimeState {
    return {
      projects: stored.projects,
      chatIndex: new Map<string, ChatRef>(Object.entries(stored.chatIndex)),
      expandedProjectIds,
      nativeConversationIds,
      unreadConversationIds,
      activeConversationId,
      uiPrefs: stored.uiPrefs
    };
  }

  let latestRuntimeState: RuntimeState | null = null;

  const panel = createProjectsPanel({
    shadow: panelShadow as unknown as ShadowRoot,
    overlayShadow: overlayShadow as unknown as ShadowRoot,
    getSyncStatus: () => syncStatus,
    onSyncNow: async () => {
      syncStatus = { ...syncStatus, state: 'idle', lastSyncedAt: nowClock };
      return syncStatus;
    },
    onConnectGoogleDrive: async () => {
      syncStatus = { ...syncStatus, enabled: true, state: 'idle', lastSyncedAt: nowClock };
      return syncStatus;
    },
    onDisconnectGoogleDrive: async () => {
      syncStatus = { ...syncStatus, enabled: false, state: 'disabled', lastSyncedAt: null };
      return syncStatus;
    },
    onSaveProject: async (project: Project, editing: boolean) => {
      if (failNextSave) {
        failNextSave = false;
        throw new Error('Simulated storage write error');
      }
      const res = await service.handleMessage({ type: 'upsertProject', project, editing });
      assert.equal(res.ok, true);
      if (res.ok && res.state) {
        latestRuntimeState = toRuntimeState(res.state);
        panel.render(latestRuntimeState);
      }
    },
    onToggleProjectPin: async (projectId, isPinned) => {
      const res = await service.handleMessage({ type: 'setProjectPinned', projectId, isPinned });
      assert.equal(res.ok, true);
      if (res.ok && res.state) {
        latestRuntimeState = toRuntimeState(res.state);
        panel.render(latestRuntimeState);
      }
    },
    onToggleProjectExpand: (projectId) => {
      if (expandedProjectIds.has(projectId)) expandedProjectIds.delete(projectId);
      else expandedProjectIds.add(projectId);
      if (latestRuntimeState) panel.render(latestRuntimeState);
    },
    onDeleteProject: (projectId) => {
      void (async () => {
        const res = await service.handleMessage({ type: 'deleteProject', projectId });
        assert.equal(res.ok, true);
        expandedProjectIds.delete(projectId);
        if (res.ok && res.state) {
          latestRuntimeState = toRuntimeState(res.state);
          panel.render(latestRuntimeState);
        }
      })();
    },
    onNewChatInProject: (projectId) => {
      pendingNewChatCalls.push(projectId);
    },
    onCancelPendingNewChat: () => {
      cancelPendingCalls += 1;
    },
    onToggleCollapse: (collapsed) => {
      void (async () => {
        const res = await service.handleMessage({ type: 'updateUiPrefs', prefs: { projectsCollapsed: collapsed } });
        assert.equal(res.ok, true);
        if (res.ok && res.state) {
          latestRuntimeState = toRuntimeState(res.state);
          panel.render(latestRuntimeState);
        }
      })();
    },
    onToggleIconMotion: (enabled) => {
      void (async () => {
        const res = await service.handleMessage({ type: 'updateUiPrefs', prefs: { iconMotionEnabled: enabled } });
        assert.equal(res.ok, true);
        if (res.ok && res.state) {
          latestRuntimeState = toRuntimeState(res.state);
          panel.render(latestRuntimeState);
        }
      })();
    },
    getResponseFoldingEnabled: () => responseFoldingEnabled,
    onToggleResponseFolding: (enabled) => {
      responseFoldingEnabled = enabled;
      panel.syncResponseFolding(enabled);
    },
    onRemoveChatFromProject: async (conversationId) => {
      const res = await service.handleMessage({ type: 'moveChat', conversationId, projectId: null });
      assert.equal(res.ok, true);
      if (res.ok && res.state) {
        latestRuntimeState = toRuntimeState(res.state);
        panel.render(latestRuntimeState);
      }
    },
    onMoveChatToProject: async (conversationId, projectId) => {
      const res = await service.handleMessage({ type: 'moveChat', conversationId, projectId });
      assert.equal(res.ok, true);
      if (res.ok && res.state) {
        latestRuntimeState = toRuntimeState(res.state);
        panel.render(latestRuntimeState);
      }
    },
    onUndoMoveChat: async (conversationId, expectedCurrentProjectId, restoreProjectId) => {
      const res = await service.handleMessage({
        type: 'moveChat',
        conversationId,
        projectId: restoreProjectId,
        expectedCurrentProjectId
      });
      assert.equal(res.ok, true);
      if (res.ok && res.state) {
        latestRuntimeState = toRuntimeState(res.state);
        panel.render(latestRuntimeState);
      }
    },
    canRunNativeChatAction: (conversationId) => nativeConversationIds.has(conversationId),
    onNativeChatAction: async (conversationId, action) => {
      nativeActionCalls.push({ conversationId, action });
      return true;
    }
  });

  async function refreshFromBackground(): Promise<RuntimeState> {
    const res = await service.handleMessage({ type: 'getState' });
    assert.equal(res.ok, true);
    assert.ok(res.state);
    latestRuntimeState = toRuntimeState(res.state);
    panel.render(latestRuntimeState);
    return latestRuntimeState;
  }

  await refreshFromBackground();

  activeCleanups.push(() => {
    panel.destroy();
    service.dispose();
  });

  return {
    dom,
    service,
    panel,
    panelHost,
    overlayHost,
    panelShadow: panelShadow as FixtureShadowRoot,
    overlayShadow: overlayShadow as FixtureShadowRoot,
    expandedProjectIds,
    nativeConversationIds,
    unreadConversationIds,
    setActiveConversationId: (id: string | null) => { activeConversationId = id; },
    getResponseFoldingEnabled: () => responseFoldingEnabled,
    getSyncStatus: () => syncStatus,
    setSyncStatus: (next: CloudSyncStatus) => {
      syncStatus = next;
      panel.setSyncStatus(next);
    },
    setFailNextSave: (fail: boolean) => { failNextSave = fail; },
    nativeActionCalls,
    pendingNewChatCalls,
    getCancelPendingCalls: () => cancelPendingCalls,
    refreshFromBackground
  };
}

const activeCleanups: (() => void)[] = [];

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.();
  }
  restoreDomGlobals();
});

test('panel mounts empty state, toggles section collapse via background service, and reflects collapsed unread indicator', async () => {
  const h = await createPanelHarness();
  const panelRoot = h.panelShadow.getElementById('gp-panel-root')!;
  assert.ok(panelRoot);

  // Empty state renders inline "New Project" row and no header "+" button
  assert.ok(panelRoot.querySelector('.gp-row.gp-new[data-gp-action="new-project"]'));
  assert.equal(panelRoot.querySelector('.gp-create[data-gp-action="new-project"]'), null);

  const sectionToggle = panelRoot.querySelector('[data-gp-action="toggle-section"]')!;
  const listContainer = panelRoot.querySelector('[data-gp-list-container]')!;
  assert.equal(sectionToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(listContainer.inert, false);

  // Seed a project with an unread chat
  const created = await h.service.handleMessage({
    type: 'upsertProject',
    editing: false,
    project: {
      id: 'p-alpha',
      name: 'Alpha',
      icon: 'coding',
      iconStyle: 'duotone',
      isPinned: false,
      createdAt: 100,
      updatedAt: 100,
      sortIndex: 100
    }
  });
  assert.equal(created.ok, true);
  await h.service.handleMessage({
    type: 'upsertChatRefs',
    chats: [{ conversationId: 'chat-u1', title: 'Unread Chat', lastUrl: '/app/chat-u1' }]
  });
  await h.service.handleMessage({ type: 'moveChat', conversationId: 'chat-u1', projectId: 'p-alpha' });
  h.unreadConversationIds.add('chat-u1');
  await h.refreshFromBackground();

  // Header "+" button now appears when projects exist
  assert.ok(panelRoot.querySelector('.gp-create[data-gp-action="new-project"]'));
  const refreshedToggle = panelRoot.querySelector('[data-gp-action="toggle-section"]')!;
  assert.equal(refreshedToggle.getAttribute('data-gp-unread'), 'true');
  assert.equal(refreshedToggle.getAttribute('aria-label'), null);

  // Collapse section by clicking header (also verify keyboard Enter toggles back)
  refreshedToggle.click();
  await flushMicrotasks();

  const collapsedContainer = panelRoot.querySelector('[data-gp-list-container]')!;
  assert.equal(refreshedToggle.classList.contains('collapsed'), true);
  assert.equal(refreshedToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(refreshedToggle.getAttribute('aria-label'), 'Projects (Unread)');
  assert.equal(collapsedContainer.classList.contains('collapsed'), true);
  assert.equal(collapsedContainer.inert, true);

  // Keyboard Enter expands section again
  refreshedToggle.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await flushMicrotasks();
  assert.equal(refreshedToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(collapsedContainer.inert, false);
});

test('create and edit project modal locks template auto-fill, style/color switching, error draft retention, and save toast', async () => {
  const h = await createPanelHarness({ failNextProjectSave: true });
  const panelRoot = h.panelShadow.getElementById('gp-panel-root')!;
  const overlayLayer = h.overlayShadow.getElementById('gp-overlay-layer')!;

  // Click "New Project" row
  panelRoot.querySelector('[data-gp-action="new-project"]')!.click();

  const backdrop = overlayLayer.querySelector('.gp-modal-backdrop')!;
  assert.equal(backdrop.dataset.gpMotionState, 'open');
  assert.equal(backdrop.hasAttribute('data-gp-icon-palette'), true);

  const input = backdrop.querySelector<FixtureInputElement>('[data-gp-name-input]')!;
  const confirm = backdrop.querySelector<FixtureButtonElement>('[data-gp-action="confirm"]')!;
  assert.equal(input.value, '');
  assert.equal(input.placeholder, 'Create');
  assert.equal(backdrop.querySelector('[data-gp-action="close"]'), null);
  assert.equal(confirm.disabled, true);
  assert.equal(confirm.getAttribute('aria-label'), 'Done');
  assert.ok(confirm.querySelector('svg'));
  assert.equal(confirm.textContent.trim(), '');

  // Mouse click (detail > 0) on template chip fills template name while input is clean
  const codingChip = backdrop.querySelector<FixtureButtonElement>('[data-gp-template="coding"]')!;
  codingChip.click();
  assert.equal(codingChip.classList.contains('selected'), true);
  assert.equal(codingChip.getAttribute('aria-pressed'), 'true');
  assert.equal(input.value, 'Coding');
  assert.equal(confirm.disabled, false);

  // User edits project name -> inputDirty becomes true -> clicking another icon must NOT overwrite user name
  input.value = 'Research Core';
  input.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  const travelChip = backdrop.querySelector<FixtureButtonElement>('[data-gp-template="travel"]')!;
  travelChip.click();
  assert.equal(input.value, 'Research Core');
  assert.equal(travelChip.getAttribute('aria-pressed'), 'true');
  assert.equal(codingChip.getAttribute('aria-pressed'), 'false');

  const options = backdrop.querySelectorAll('.gp-icon-style-option');
  assert.equal(options.length, 3);
  for (const option of options) {
    const radio = option.querySelector('input')!;
    assert.equal(radio.getAttribute('aria-label'), option.getAttribute('title'));
    assert.equal(option.querySelector('svg'), null);
    assert.equal(option.textContent.trim(), option.getAttribute('title'));
  }

  const stylePicker = backdrop.querySelector<FixtureButtonElement>('.gp-style-picker')!;
  const styleMenu = backdrop.querySelector('.gp-icon-style-switcher')!;
  assert.equal(stylePicker.querySelector('.gp-style-sample'), null);
  assert.equal(styleMenu.hidden, true);
  stylePicker.click();
  assert.equal(stylePicker.getAttribute('aria-expanded'), 'true');
  assert.equal(styleMenu.hidden, false);
  stylePicker.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(styleMenu.hidden, true);
  assert.equal(backdrop.dataset.gpMotionState, 'open');

  // Switch icon style radio to outline and pick custom hex color
  stylePicker.click();
  const outlineRadio = backdrop.querySelector<FixtureInputElement>('input[name="gp-project-icon-style"][value="outline"]')!;
  outlineRadio.click();
  assert.equal(outlineRadio.checked, true);
  assert.equal(styleMenu.hidden, true);
  assert.equal(stylePicker.getAttribute('aria-label'), 'Project icon style: Outline');
  assert.match(travelChip.innerHTML, /data-gp-icon-style="outline"/);

  const picker = backdrop.querySelector<FixtureButtonElement>('.gp-color-picker')!;
  const colors = backdrop.querySelector('.gp-color-row')!;
  assert.equal(colors.hidden, true);
  picker.click();
  assert.equal(picker.getAttribute('aria-expanded'), 'true');
  picker.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(colors.hidden, true);
  assert.equal(backdrop.dataset.gpMotionState, 'open');
  const customColorDot = backdrop.querySelectorAll<FixtureButtonElement>('[data-gp-color]')[2]!;
  const chosenColor = customColorDot.dataset.gpColor;
  const palette = backdrop.querySelectorAll<FixtureButtonElement>('[data-gp-color]')[0]!;
  assert.equal(backdrop.hasAttribute('data-gp-icon-palette'), true);
  picker.click();
  customColorDot.click();
  assert.equal(palette.getAttribute('aria-pressed'), 'false');
  assert.equal(backdrop.style.getPropertyValue('--gp-grid-icon-color'), chosenColor);
  assert.equal(colors.hidden, true);
  assert.equal(picker.getAttribute('aria-label'), 'Project color: Red');
  picker.click();
  palette.click();
  assert.equal(picker.getAttribute('aria-label'), 'Project color: Multicolor');
  assert.equal(backdrop.hasAttribute('data-gp-icon-palette'), true);
  assert.equal(customColorDot.getAttribute('aria-pressed'), 'false');
  assert.equal(travelChip.getAttribute('aria-pressed'), 'true');
  picker.click();
  customColorDot.click();
  assert.equal(backdrop.hasAttribute('data-gp-icon-palette'), false);
  assert.equal(customColorDot.getAttribute('aria-pressed'), 'true');

  // First save fails: modal stays open, preserves draft, displays error status
  confirm.click();
  await flushMicrotasks();
  assert.equal(backdrop.dataset.gpMotionState, 'open');
  assert.equal(
    backdrop.querySelector('[data-gp-form-status]')!.textContent,
    'Could not save this project. Your changes are still here. Please try again.'
  );
  assert.equal(input.value, 'Research Core');
  assert.equal(confirm.disabled, false);

  // Retry save succeeds: modal closes, toast opens, project row renders
  confirm.click();
  await flushMicrotasks();
  assert.equal(backdrop.dataset.gpMotionState, 'closed');

  const toast = overlayLayer.querySelector('.gp-toast')!;
  assert.equal(toast.dataset.gpMotionState, 'open');
  assert.equal(toast.textContent, 'Project created');

  const projectEl = panelRoot.querySelector('.gp-project')!;
  assert.ok(projectEl);
  assert.ok(projectEl.textContent.includes('Research Core'));

  // Open project menu -> Edit -> verify populated fields and save update
  projectEl.querySelector('[data-gp-action="project-menu"]')!.click();
  const projectMenu = overlayLayer.querySelector('.gp-project-menu')!;
  assert.equal(projectMenu.dataset.gpMotionState, 'open');
  projectMenu.querySelector('[data-gp-menu="edit"]')!.click();

  assert.equal(backdrop.dataset.gpMotionState, 'open');
  assert.equal(backdrop.querySelector('[data-gp-modal-title]')!.textContent, 'Edit Project');
  assert.equal(input.placeholder, 'Name');
  assert.equal(confirm.getAttribute('aria-label'), 'Save');
  assert.equal(input.value, 'Research Core');
  assert.equal(outlineRadio.checked, true);
  assert.equal(customColorDot.dataset.gpColor, chosenColor);
  assert.equal(customColorDot.getAttribute('aria-pressed'), 'true');

  input.value = 'Research Core v2';
  input.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  confirm.click();
  await flushMicrotasks();

  assert.equal(backdrop.dataset.gpMotionState, 'closed');
  assert.equal(toast.textContent, 'Project saved');
  assert.ok(panelRoot.querySelector('.gp-project')!.textContent.includes('Research Core v2'));
});

test('project menu enforces two-step confirm delete and optimistic pin toggle', async () => {
  const h = await createPanelHarness();
  await h.service.handleMessage({
    type: 'upsertProject',
    editing: false,
    project: {
      id: 'p-del',
      name: 'Disposable',
      icon: 'default',
      iconStyle: 'duotone',
      isPinned: false,
      createdAt: 100,
      updatedAt: 100,
      sortIndex: 100
    }
  });
  await h.refreshFromBackground();

  const panelRoot = h.panelShadow.getElementById('gp-panel-root')!;
  const overlayLayer = h.overlayShadow.getElementById('gp-overlay-layer')!;

  assert.equal(panelRoot.querySelector('.gp-project-pin'), null);
  // Pin project via project menu
  panelRoot.querySelector('.gp-project [data-gp-action="project-menu"]')!.click();
  const projectMenu = overlayLayer.querySelector('.gp-project-menu')!;
  assert.equal(projectMenu.dataset.gpMotionState, 'open');
  assert.ok(projectMenu.querySelector('[data-gp-menu="pin"]')!.textContent.includes('Pin'));

  assert.equal(projectMenu.querySelector('[data-gp-menu="pin"] path[fill="currentColor"]'), null);
  projectMenu.querySelector('[data-gp-menu="pin"]')!.click();
  await flushMicrotasks();
  assert.equal(projectMenu.dataset.gpMotionState, 'closed');
  assert.equal(overlayLayer.querySelector('.gp-toast')!.textContent, 'Project pinned');

  assert.ok(panelRoot.querySelector('.gp-project-pin path[fill="currentColor"]'));
  const afterPin = await h.service.handleMessage({ type: 'getState' });
  assert.equal(afterPin.ok && afterPin.state?.projects[0]?.isPinned, true);

  // Reopen menu -> verify "Unpin" label and test two-step delete
  panelRoot.querySelector('.gp-project [data-gp-action="project-menu"]')!.click();
  assert.ok(projectMenu.querySelector('[data-gp-menu="pin"]')!.textContent.includes('Unpin'));

  const deleteBtn = projectMenu.querySelector('[data-gp-menu="delete"]')!;
  const hint = projectMenu.querySelector('[data-gp-menu-confirm-hint]')!;
  assert.equal(hint.hidden, true);

  // First click enters confirming state without deleting
  deleteBtn.click();
  await flushMicrotasks();
  assert.equal(projectMenu.dataset.gpMotionState, 'open');
  assert.equal(deleteBtn.classList.contains('confirming'), true);
  assert.ok(deleteBtn.textContent.includes('Confirm Delete'));
  assert.equal(hint.hidden, false);
  assert.equal(hint.textContent, 'Chats stay in Gemini');
  assert.ok(panelRoot.querySelector('.gp-project[data-gp-project-id="p-del"]'));

  // Second click confirms deletion
  deleteBtn.click();
  await flushMicrotasks();
  assert.equal(projectMenu.dataset.gpMotionState, 'closed');
  assert.equal(panelRoot.querySelector('.gp-project[data-gp-project-id="p-del"]'), null);
});

test('section menu renders Drive sync state transitions, help disclosure, and preference toggles', async () => {
  const h = await createPanelHarness();
  const panelRoot = h.panelShadow.getElementById('gp-panel-root')!;
  const overlayLayer = h.overlayShadow.getElementById('gp-overlay-layer')!;
  const sectionMenuBtn = panelRoot.querySelector<FixtureButtonElement>('[data-gp-action="section-menu"]')!;

  sectionMenuBtn.click();
  const sectionMenu = overlayLayer.querySelector('.gp-section-menu')!;
  assert.equal(sectionMenu.dataset.gpMotionState, 'open');

  // Disconnected state: header is clickable button "Connect", Sync now & Disconnect hidden
  const connectHeader = sectionMenu.querySelector<FixtureButtonElement>('[data-gp-section-action="connect-drive"]')!;
  assert.ok(connectHeader);
  assert.ok(connectHeader.textContent.includes('Connect'));
  assert.equal(sectionMenu.querySelector<FixtureButtonElement>('.gp-drive-action')!.hidden, true);
  assert.equal(sectionMenu.querySelector<FixtureButtonElement>('[data-gp-section-action="disconnect-drive"]')!.hidden, true);

  // Toggle sync help disclosure
  const helpBtn = sectionMenu.querySelector<FixtureButtonElement>('[data-gp-section-action="toggle-sync-help"]')!;
  const helpCollapse = sectionMenu.querySelector('.gp-sync-help-collapse')!;
  assert.equal(helpBtn.getAttribute('aria-expanded'), 'false');
  helpBtn.click();
  assert.equal(helpBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(helpCollapse.classList.contains('open'), true);

  // Toggle icon motion & response folding checkboxes
  const iconMotionToggle = sectionMenu.querySelector('[data-gp-section-action="toggle-icon-motion"]')!;
  const foldingToggle = sectionMenu.querySelector('[data-gp-section-action="toggle-response-folding"]')!;
  assert.equal(iconMotionToggle.getAttribute('aria-checked'), 'true');
  assert.equal(foldingToggle.getAttribute('aria-checked'), 'true');

  iconMotionToggle.click();
  foldingToggle.click();
  await flushMicrotasks();

  assert.equal(iconMotionToggle.getAttribute('aria-checked'), 'false');
  assert.equal(foldingToggle.getAttribute('aria-checked'), 'false');
  assert.equal(foldingToggle.querySelector('.gp-menu-switch')!.classList.contains('checked'), false);
  assert.equal(iconMotionToggle.querySelector('.gp-menu-switch')!.classList.contains('checked'), false);
  assert.equal(h.getResponseFoldingEnabled(), false);

  // Connect Google Drive -> closes menu and shows toast
  connectHeader.click();
  await flushMicrotasks();
  assert.equal(sectionMenu.dataset.gpMotionState, 'closed');
  assert.equal(overlayLayer.querySelector('.gp-toast')!.textContent, 'Connected to Google Drive');

  // Reopen in connected synced state -> non-clickable .gp-sync-header + Sync now + Disconnect visible
  sectionMenuBtn.click();
  assert.ok(sectionMenu.querySelector('.gp-sync-header'));
  assert.equal(sectionMenu.querySelector('.gp-sync-meta')!.textContent, 'Synced');
  const syncNowBtn = sectionMenu.querySelector<FixtureButtonElement>('[data-gp-section-action="sync-now"]')!;
  assert.ok(syncNowBtn);
  assert.equal(syncNowBtn.hidden, false);

  // Dynamic transition to auth_expired updates header warning dot and switches action to Reconnect
  h.setSyncStatus({
    ...h.getSyncStatus(),
    enabled: true,
    state: 'auth_expired',
    lastError: 'Session expired'
  });
  assert.equal(sectionMenuBtn.classList.contains('has-alert'), true);
  assert.equal(sectionMenuBtn.querySelector('.gp-sync-dot')!.classList.contains('visible'), true);
  assert.equal(sectionMenu.querySelector('.gp-sync-meta')!.textContent, 'Reconnect needed');
  assert.ok(sectionMenu.querySelector('[data-gp-section-action="reconnect-drive"]'));
});

test('chat menu move/remove actions trigger Undo Toast that conditionally restores previous project assignment', async () => {
  const h = await createPanelHarness();
  await h.service.handleMessage({
    type: 'upsertProject',
    editing: false,
    project: {
      id: 'p-one',
      name: 'Workspace One',
      icon: 'default',
      iconStyle: 'duotone',
      isPinned: false,
      createdAt: 100,
      updatedAt: 100,
      sortIndex: 100
    }
  });
  await h.service.handleMessage({
    type: 'upsertProject',
    editing: false,
    project: {
      id: 'p-two',
      name: 'Workspace Two',
      icon: 'coding',
      iconStyle: 'duotone',
      isPinned: false,
      createdAt: 200,
      updatedAt: 200,
      sortIndex: 200
    }
  });
  await h.service.handleMessage({
    type: 'upsertChatRefs',
    chats: [{ conversationId: 'chat-move-1', title: 'Architecture Review', lastUrl: '/app/chat-move-1' }]
  });
  await h.service.handleMessage({
    type: 'moveChat',
    conversationId: 'chat-move-1',
    projectId: 'p-one'
  });
  h.nativeConversationIds.add('chat-move-1');
  h.expandedProjectIds.add('p-one');
  h.expandedProjectIds.add('p-two');
  await h.refreshFromBackground();

  const panelRoot = h.panelShadow.getElementById('gp-panel-root')!;
  const overlayLayer = h.overlayShadow.getElementById('gp-overlay-layer')!;

  const chatKebab = panelRoot.querySelector('.gp-chat-row[data-gp-chat-id="chat-move-1"] [data-gp-action="chat-menu"]')!;
  chatKebab.click();

  const chatMenu = overlayLayer.querySelector('.gp-chat-menu')!;
  assert.equal(chatMenu.dataset.gpMotionState, 'open');
  assert.ok(chatMenu.querySelector('[data-gp-chat-action="native-share"]'));
  assert.ok(chatMenu.querySelector('[data-gp-chat-action="native-rename"]'));
  assert.ok(chatMenu.querySelector('[data-gp-chat-action="native-delete"]'));

  // Move chat from Workspace One -> Workspace Two
  const moveOption = chatMenu.querySelector('[data-gp-chat-action="move"][data-gp-target-project="p-two"]')!;
  moveOption.click();
  await flushMicrotasks();

  assert.equal(chatMenu.dataset.gpMotionState, 'closed');
  assert.equal(panelRoot.querySelector('.gp-project[data-gp-project-id="p-one"] [data-gp-chat-id="chat-move-1"]'), null);
  assert.ok(panelRoot.querySelector('.gp-project[data-gp-project-id="p-two"] [data-gp-chat-id="chat-move-1"]'));

  // Click Undo action on Toast -> restores chat back to Workspace One
  const toast = overlayLayer.querySelector('.gp-toast')!;
  assert.equal(toast.dataset.gpMotionState, 'open');
  assert.ok(toast.textContent.includes('Moved to Workspace Two'));
  const undoBtn = toast.querySelector('.gp-toast-action')!;
  assert.equal(undoBtn.textContent, 'Undo');
  undoBtn.click();
  await flushMicrotasks();

  assert.ok(panelRoot.querySelector('.gp-project[data-gp-project-id="p-one"] [data-gp-chat-id="chat-move-1"]'));
  assert.equal(panelRoot.querySelector('.gp-project[data-gp-project-id="p-two"] [data-gp-chat-id="chat-move-1"]'), null);
});

test('theme MutationObserver, PendingNewChatPill ResizeObserver, and destroy lifecycle clean up cleanly', async () => {
  const h = await createPanelHarness();
  const main = addElement(h.dom.body, 'main');
  const form = addElement(main, 'form');
  const composer = addElement(form, 'div', { role: 'textbox', contenteditable: 'true' });
  form.setBoundingClientRect({ left: 300, top: 760, width: 680, height: 80 });
  composer.setBoundingClientRect({ left: 310, top: 770, width: 660, height: 60 });

  // Initial light theme -> switch body data-theme="dark" and flush FakeMutationObserver
  assert.equal(h.panelHost.dataset.gpTheme, 'light');
  h.dom.body.setAttribute('data-theme', 'dark');
  FakeMutationObserver.flush([{ type: 'attributes', target: h.dom.body, attributeName: 'data-theme' }]);
  assert.equal(h.panelHost.dataset.gpTheme, 'dark');
  assert.equal(h.panelHost.classList.contains('dark'), true);
  assert.equal(h.overlayHost.classList.contains('dark'), true);

  // PendingNewChatPill mounts above composer, tracks ResizeObserver, and triggers onCancelPendingNewChat
  const targetProject: Project = {
    id: 'p-pill',
    name: 'Pill Target',
    icon: 'travel',
    iconStyle: 'duotone',
    isPinned: false,
    createdAt: 1,
    updatedAt: 1,
    sortIndex: 1
  };
  h.panel.setPendingNewChatProject(targetProject);
  const overlayLayer = h.overlayShadow.getElementById('gp-overlay-layer')!;
  const pill = overlayLayer.querySelector<FixtureElement>('.gp-pending-new-chat')!;
  assert.equal(pill.hidden, false);
  assert.ok(pill.textContent.includes('Pill Target'));

  form.setBoundingClientRect({ left: 360, top: 720, width: 600, height: 96 });
  FakeResizeObserver.flush(form);
  assert.equal(pill.style.getPropertyValue('visibility'), '');

  pill.querySelector('.gp-pending-chat-cancel')!.click();
  assert.equal(h.getCancelPendingCalls(), 1);

  h.panel.destroy();
  assert.equal(overlayLayer.children.length, 0);
});
