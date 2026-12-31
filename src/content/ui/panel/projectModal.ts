import { isProjectIconStyle } from '../../../shared/storage';
import {
  DEFAULT_PROJECT_ICON_STYLE,
  type Project,
  type ProjectIcon,
  type ProjectIconStyle,
  PROJECT_ICON_STYLES
} from '../../../shared/types';
import {
  ADAPTIVE_PROJECT_COLOR,
  COLOR_OPTIONS,
  getIconLabel,
  getPaletteIconColor,
  ICON_OPTIONS,
  renderIconSvg,
  resolveProjectIconColor
} from '../icons';
import { hideSurface, showSurface } from '../motion';
import { bindProjectIconMotion } from '../projectIconMotion';
import { renderUiIcon } from '../uiIcons';

type ModalMode = 'create' | 'edit';
const MULTICOLOR = 'multicolor';
const STYLE_PREVIEW_ICON: ProjectIcon = 'world';

function renderProjectNameInputWithIcon(): string {
  return `
    <div class="gp-namebox" data-gp-namebox>
      <span class="gp-icon-button" data-gp-current-icon aria-hidden="true"></span>
      <input class="gp-name-input" data-gp-name-input type="text" placeholder="Project name" aria-label="Project name" />
    </div>
  `;
}

export interface ProjectModalCreateOptions {
  assignConversationId?: string;
}

export interface ProjectModalCallbacks {
  onSaveProject: (project: Project, editing: boolean) => Promise<void>;
  onSaved?: (project: Project, editing: boolean, assignConversationId: string | null) => void | Promise<void>;
  resolveReturnFocus?: (editingProjectId: string | null) => HTMLElement | null;
  onBeforeOpen?: () => void;
  isIconMotionEnabled?: () => boolean;
}

export function createProjectModal(
  layer: HTMLElement,
  signal: AbortSignal,
  callbacks: ProjectModalCallbacks
) {
  const backdrop = document.createElement('div');
  backdrop.className = 'gp-modal-backdrop';
  backdrop.innerHTML = `
    <div class="gp-modal" data-gp-motion-surface role="dialog" tabindex="-1" aria-modal="true" aria-labelledby="gp-project-dialog-title">
      <div class="gp-modal-header">
        <h2 id="gp-project-dialog-title" data-gp-modal-title>Create Project</h2>
        <button class="gp-modal-close" data-gp-action="close" aria-label="Close">
          ${renderUiIcon('x', 18)}
        </button>
      </div>
      <div class="gp-modal-body">
      ${renderProjectNameInputWithIcon()}
      <p class="gp-form-status" role="alert" data-gp-form-status></p>
      <div class="gp-template-row" data-gp-template-row role="group" aria-label="Project icon">
        <div class="gp-icon-toolbar">
          <button class="gp-color-picker" type="button" aria-expanded="false" aria-controls="gp-color-options">
            <span class="gp-color-sample" aria-hidden="true"></span>
            <span class="gp-color-name"></span>
            ${renderUiIcon('chevronDown', 16)}
          </button>
          <div id="gp-color-options" class="gp-color-row" role="group" aria-label="Project color" hidden>
            <button class="gp-color-dot gp-color-multicolor" type="button" data-gp-color="${MULTICOLOR}"
              title="Multicolor" aria-label="Multicolor" aria-pressed="false"></button>
            ${COLOR_OPTIONS.map(({ color, label }) => `
              <button class="gp-color-dot${color === ADAPTIVE_PROJECT_COLOR ? ' gp-color-adaptive' : ''}"
                type="button" data-gp-color="${color}" title="${label}" aria-label="${label}" aria-pressed="false"
                ${color === ADAPTIVE_PROJECT_COLOR ? '' : `style="--gp-choice-color:${color}"`}></button>
            `).join('')}
          </div>
          <div class="gp-style-picker-wrap">
            <button class="gp-style-picker" type="button" aria-expanded="false" aria-controls="gp-style-options">
              <span class="gp-style-sample" aria-hidden="true">${renderIconSvg(STYLE_PREVIEW_ICON, DEFAULT_PROJECT_ICON_STYLE)}</span>
              <span class="gp-style-name"></span>
              ${renderUiIcon('chevronDown', 16)}
            </button>
            <div id="gp-style-options" class="gp-icon-style-switcher" role="radiogroup" aria-label="Project icon style" hidden>
              ${PROJECT_ICON_STYLES.map((style) => {
                const label = style[0].toUpperCase() + style.slice(1);
                return `
                  <label class="gp-icon-style-option" title="${label}">
                    <input type="radio" name="gp-project-icon-style" value="${style}" aria-label="${label}" ${style === DEFAULT_PROJECT_ICON_STYLE ? 'checked' : ''}>
                    <span>${renderIconSvg(STYLE_PREVIEW_ICON, style)}<em>${label}</em></span>
                  </label>
                `;
              }).join('')}
            </div>
          </div>
        </div>
        <div class="gp-template-grid">
          ${ICON_OPTIONS.map((icon) => `
            <button class="gp-template-chip" type="button" data-gp-template="${icon.id}" data-gp-template-label="${icon.label}"
              title="${icon.label}" aria-label="${icon.label}" aria-pressed="false"
              style="--gp-icon-palette-color:${getPaletteIconColor(icon.id)}">
            </button>
          `).join('')}
        </div>
      </div>
      </div>
      <div class="gp-modal-actions gp-project-actions">
        <button class="gp-tool-button" type="button" data-gp-action="cancel" data-gp-press>Cancel</button>
        <button class="gp-primary" type="button" data-gp-action="confirm" data-gp-press disabled>
          ${renderUiIcon('check', 22)}
        </button>
      </div>
    </div>
  `;
  layer.appendChild(backdrop);

  const dialog = backdrop.querySelector<HTMLElement>('.gp-modal')!;
  const titleEl = backdrop.querySelector<HTMLElement>('[data-gp-modal-title]')!;
  const statusEl = backdrop.querySelector<HTMLElement>('[data-gp-form-status]')!;
  const input = backdrop.querySelector<HTMLInputElement>('[data-gp-name-input]')!;
  const iconPreview = backdrop.querySelector<HTMLElement>('[data-gp-current-icon]')!;
  const templateRow = backdrop.querySelector<HTMLElement>('[data-gp-template-row]')!;
  const confirmButton = backdrop.querySelector<HTMLButtonElement>('[data-gp-action="confirm"]')!;
  const cancelButton = backdrop.querySelector<HTMLButtonElement>('[data-gp-action="cancel"]')!;
  const closeButton = backdrop.querySelector<HTMLButtonElement>('[data-gp-action="close"]')!;
  const iconStylePicker = backdrop.querySelector<HTMLButtonElement>('.gp-style-picker')!;
  const iconStyleSample = iconStylePicker.querySelector<HTMLElement>('.gp-style-sample')!;
  const iconStyleName = iconStylePicker.querySelector<HTMLElement>('.gp-style-name')!;
  const iconStyleSwitcher = backdrop.querySelector<HTMLElement>('.gp-icon-style-switcher')!;
  const iconStyleInputs = backdrop.querySelectorAll<HTMLInputElement>('[name="gp-project-icon-style"]');
  const iconOptions = backdrop.querySelectorAll<HTMLButtonElement>('[data-gp-template]');
  const colorPicker = backdrop.querySelector<HTMLButtonElement>('.gp-color-picker')!;
  const colorRow = backdrop.querySelector<HTMLElement>('.gp-color-row')!;
  const colorSample = colorPicker.querySelector<HTMLElement>('.gp-color-sample')!;
  const colorName = colorPicker.querySelector<HTMLElement>('.gp-color-name')!;
  const colorOptions = backdrop.querySelectorAll<HTMLButtonElement>('[data-gp-color]');

  const iconMotion = bindProjectIconMotion(
    backdrop,
    '.gp-template-chip',
    () => callbacks.isIconMotionEnabled?.() ?? true,
    signal
  );

  let mode: ModalMode = 'create';
  let draftId = '';
  let editingProjectId: string | null = null;
  let editingProject: Project | null = null;
  let pendingAssignConversationId: string | null = null;
  let selectedIcon: ProjectIcon = 'default';
  let iconStyle: ProjectIconStyle = DEFAULT_PROJECT_ICON_STYLE;
  let renderedIconStyle: ProjectIconStyle | null = null;
  let selectedColor = MULTICOLOR;
  let inputDirty = false;
  let saving = false;
  let confirmLabel = 'Done';
  const disabledBeforeSave = new Map<HTMLInputElement | HTMLButtonElement, boolean>();

  function isOpen(): boolean {
    return backdrop.dataset.gpMotionState === 'open';
  }

  function getIconColor(): string {
    return selectedColor === MULTICOLOR ? getPaletteIconColor(selectedIcon) : selectedColor;
  }

  function formatStyleLabel(style: ProjectIconStyle): string {
    return style[0].toUpperCase() + style.slice(1);
  }

  function updateIconButton() {
    iconPreview.innerHTML = renderIconSvg(selectedIcon, iconStyle, getIconColor());
    const styleLabel = formatStyleLabel(iconStyle);
    iconStyleName.textContent = styleLabel;
    iconStylePicker.setAttribute('aria-label', `Project icon style: ${styleLabel}`);
    iconStyleSample.innerHTML = renderIconSvg(STYLE_PREVIEW_ICON, iconStyle, selectedColor === MULTICOLOR ? undefined : getIconColor());
  }

  function setStyleMenuOpen(open: boolean) {
    if (open) setPaletteOpen(false);
    iconStyleSwitcher.hidden = !open;
    iconStylePicker.setAttribute('aria-expanded', String(open));
  }

  function renderIcons(instant = false) {
    if (instant && iconStyleSwitcher) {
      iconStyleSwitcher.setAttribute('data-gp-motion-instant', '');
    }
    iconStyleInputs.forEach((radio) => {
      radio.checked = radio.value === iconStyle;
    });
    if (instant && iconStyleSwitcher) {
      void iconStyleSwitcher.offsetWidth;
      iconStyleSwitcher.removeAttribute('data-gp-motion-instant');
    }
    if (renderedIconStyle !== iconStyle) {
      renderedIconStyle = iconStyle;
      iconOptions.forEach((option) => {
        option.innerHTML = renderIconSvg(option.dataset.gpTemplate as ProjectIcon, iconStyle);
      });
    }
    updateIconButton();
  }

  function syncIconSelection() {
    iconOptions.forEach((option) => {
      const isSelected = option.dataset.gpTemplate === selectedIcon;
      option.classList.toggle('selected', isSelected);
      option.setAttribute('aria-pressed', String(isSelected));
    });
  }

  function setPaletteOpen(open: boolean) {
    if (open) {
      iconStyleSwitcher.hidden = true;
      iconStylePicker.setAttribute('aria-expanded', 'false');
    }
    colorRow.hidden = !open;
    colorPicker.setAttribute('aria-expanded', String(open));
  }

  function syncColorSelection() {
    backdrop.toggleAttribute('data-gp-icon-palette', selectedColor === MULTICOLOR);
    const color = resolveProjectIconColor(selectedColor);
    backdrop.style.setProperty('--gp-grid-icon-color', color ?? '');
    const selection = selectedColor.toLowerCase();
    const label = selectedColor === MULTICOLOR ? 'Multicolor'
      : COLOR_OPTIONS.find(option => option.color.toLowerCase() === selection)?.label ?? selectedColor;
    colorName.textContent = label;
    colorPicker.setAttribute('aria-label', `Project color: ${label}`);
    colorSample.classList.toggle('gp-color-multicolor', selectedColor === MULTICOLOR);
    colorSample.style.setProperty('--gp-choice-color', selectedColor === MULTICOLOR ? '' : color ?? 'var(--gp-fg)');
    colorOptions.forEach((option) => {
      const isSelected = option.dataset.gpColor!.toLowerCase() === selection;
      option.classList.toggle('selected', isSelected);
      option.setAttribute('aria-pressed', String(isSelected));
    });
  }

  function setError(message: string) {
    statusEl.textContent = message;
  }

  function setConfirmLabel(label: string) {
    confirmButton.setAttribute('aria-label', label);
    confirmButton.title = label;
  }

  function setSaving(next: boolean) {
    if (saving === next) return;
    saving = next;
    dialog.setAttribute('aria-busy', String(saving));
    if (saving) {
      backdrop.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button').forEach((control) => {
        disabledBeforeSave.set(control, control.disabled);
        control.disabled = true;
      });
      setConfirmLabel('Saving…');
      dialog.focus({ preventScroll: true });
    } else {
      disabledBeforeSave.forEach((disabled, control) => {
        control.disabled = disabled;
      });
      disabledBeforeSave.clear();
      setConfirmLabel(confirmLabel);
    }
  }

  function openDialog(config: { title: string; confirmLabel: string; name: string }) {
    if (saving) return;
    callbacks.onBeforeOpen?.();
    draftId = editingProjectId || crypto.randomUUID();
    confirmLabel = config.confirmLabel;
    inputDirty = false;
    titleEl.textContent = config.title;
    setConfirmLabel(confirmLabel);
    input.value = config.name;
    templateRow.style.display = 'flex';
    setPaletteOpen(false);
    setStyleMenuOpen(false);
    setError('');
    showSurface(backdrop, 'modal', 'flex');
    input.focus();
    confirmButton.disabled = input.value.trim().length === 0;
    renderIcons(true);
    syncIconSelection();
    syncColorSelection();
  }

  function openCreate(options?: ProjectModalCreateOptions) {
    if (saving) return;
    pendingAssignConversationId = options?.assignConversationId ?? null;
    mode = 'create';
    editingProjectId = null;
    editingProject = null;
    selectedIcon = 'default';
    iconStyle = DEFAULT_PROJECT_ICON_STYLE;
    selectedColor = MULTICOLOR;
    openDialog({
      title: 'Create Project',
      confirmLabel: 'Done',
      name: ''
    });
  }

  function openEdit(project: Project) {
    if (saving) return;
    pendingAssignConversationId = null;
    mode = 'edit';
    editingProjectId = project.id;
    editingProject = project;
    selectedIcon = project.icon;
    iconStyle = project.iconStyle;
    selectedColor = project.useIconPalette ? MULTICOLOR : project.color ?? ADAPTIVE_PROJECT_COLOR;
    openDialog({
      title: 'Edit Project',
      confirmLabel: 'Save',
      name: project.name
    });
  }

  function close() {
    if (saving || !isOpen()) return;
    const returnId = editingProjectId;
    hideSurface(backdrop);
    pendingAssignConversationId = null;
    const target = callbacks.resolveReturnFocus?.(returnId) ?? null;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }

  async function handleSubmit() {
    if (saving) return;
    const name = input.value.trim();
    if (!name) return;

    const now = Date.now();
    const isEdit = mode === 'edit';
    const projectData: Project = {
      id: draftId,
      name,
      icon: selectedIcon,
      iconStyle,
      color: getIconColor(),
      useIconPalette: selectedColor === MULTICOLOR || undefined,
      isPinned: isEdit ? editingProject?.isPinned === true : false,
      createdAt: !isEdit ? now : (editingProject?.createdAt || now),
      updatedAt: now,
      sortIndex: !isEdit ? now : (editingProject?.sortIndex || now)
    };

    const assignChatId = !isEdit ? pendingAssignConversationId : null;
    setError('');
    setSaving(true);
    try {
      await callbacks.onSaveProject(projectData, isEdit);
      setSaving(false);
      close();
    } catch (error) {
      console.error('[Gemini Projects] Could not save project', error);
      setSaving(false);
      setError('Could not save this project. Your changes are still here. Please try again.');
      input.focus();
      return;
    }

    await callbacks.onSaved?.(projectData, isEdit, assignChatId);
  }

  colorPicker.addEventListener('click', () => {
    setPaletteOpen(colorRow.hidden);
  }, { signal });

  iconStylePicker.addEventListener('click', () => {
    setStyleMenuOpen(iconStyleSwitcher.hidden);
  }, { signal });

  function dismissPopovers(event: Event) {
    const path = event.composedPath();
    if (!colorRow.hidden && !path.includes(colorPicker) && !path.includes(colorRow)) {
      setPaletteOpen(false);
    }
    if (!iconStyleSwitcher.hidden && !path.includes(iconStylePicker) && !path.includes(iconStyleSwitcher)) {
      setStyleMenuOpen(false);
    }
  }
  backdrop.addEventListener('focusin', dismissPopovers, { signal });
  backdrop.addEventListener('click', dismissPopovers, { signal });

  colorOptions.forEach((option) => {
    option.addEventListener('click', () => {
      selectedColor = option.dataset.gpColor!;
      syncColorSelection();
      updateIconButton();
      setPaletteOpen(false);
      colorPicker.focus({ preventScroll: true });
    }, { signal });
  });

  backdrop.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.name !== 'gp-project-icon-style' || !isProjectIconStyle(target.value)) return;
    iconStyle = target.value;
    renderIcons();
    setStyleMenuOpen(false);
  }, { signal });

  iconOptions.forEach((chip) => {
    chip.addEventListener('click', (event) => {
      const iconId = chip.dataset.gpTemplate as ProjectIcon;
      const label = chip.dataset.gpTemplateLabel || getIconLabel(iconId);
      selectedIcon = iconId;
      updateIconButton();
      syncIconSelection();
      // 仅鼠标点击模板图标时将焦点移回名称框并选中默认名，保留键盘 Tab 遍历图标网格的体验。
      if (mode === 'create' && !inputDirty) {
        input.value = label;
        if (event.detail > 0) {
          input.focus({ preventScroll: true });
          input.select();
        }
      }
      confirmButton.disabled = input.value.trim().length === 0;
    }, { signal });
  });

  input.addEventListener('input', () => {
    inputDirty = true;
    confirmButton.disabled = input.value.trim().length === 0;
  }, { signal });

  confirmButton.addEventListener('click', () => {
    void handleSubmit();
  }, { signal });

  cancelButton.addEventListener('click', close, { signal });
  closeButton.addEventListener('click', close, { signal });
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  }, { signal });

  document.addEventListener('keydown', (event) => {
    if (!isOpen()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!colorRow.hidden) {
        setPaletteOpen(false);
        colorPicker.focus({ preventScroll: true });
        return;
      }
      if (!iconStyleSwitcher.hidden) {
        setStyleMenuOpen(false);
        iconStylePicker.focus({ preventScroll: true });
        return;
      }
      close();
    } else if (event.key === 'Tab') {
      const controls = Array.from(backdrop.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'))
        .filter((control) => control.getBoundingClientRect().height > 0);
      const active = event.composedPath()[0] as HTMLElement;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first) {
        event.preventDefault();
        dialog.focus();
      } else if (event.shiftKey && (active === first || !controls.includes(active))) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && (active === last || !controls.includes(active))) {
        event.preventDefault();
        first.focus();
      }
    } else if (event.key === 'Enter' && !event.isComposing && !saving && event.composedPath()[0] === input) {
      event.preventDefault();
      event.stopImmediatePropagation();
      confirmButton.click();
    }
  }, { capture: true, signal });

  return {
    element: backdrop,
    openCreate,
    openEdit,
    close,
    isOpen,
    isSaving: () => saving,
    resetIconMotion: () => iconMotion.resetAll()
  };
}
