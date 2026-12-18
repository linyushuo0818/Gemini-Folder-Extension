import { findComposer, getComposerPlainText } from './composer';
import { SURFACE_THEME_CSS } from '../ui/surfaceTheme';
import { observeGeminiTheme, resolveGeminiTheme } from '../ui/theme';
import { UI_FONT_STACK } from '../ui/typography';

const HOST_ID = 'gp-composer-meter-host';

export function computeComposerStats(text: string): { words: number; chars: number; tokens: number } {
  const trimmed = text.trim();
  if (!trimmed) return { words: 0, chars: 0, tokens: 0 };
  const chars = trimmed.length;
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  let cjk = 0;
  let other = 0;
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0;
    const isCjk =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af);
    if (isCjk) cjk++;
    else other++;
  }
  const tokens = Math.ceil(cjk + other / 4);
  return { words, chars, tokens };
}

class ComposerMeterController {
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private installed = false;
  private rafId = 0;
  private onSaveAsPrompt: ((draft: string) => void) | null = null;

  public install(options: { onSaveAsPrompt: (draft: string) => void }): void {
    this.onSaveAsPrompt = options.onSaveAsPrompt;
    if (this.installed) return;
    this.installed = true;

    const schedule = () => {
      if (this.rafId) return;
      this.rafId = window.requestAnimationFrame(() => {
        this.rafId = 0;
        this.sync();
      });
    };

    document.addEventListener('input', schedule, true);
    document.addEventListener('keyup', schedule, true);
    document.addEventListener('focusin', schedule, true);
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('scroll', schedule, true);
    schedule();
  }

  private ensureMounted(): void {
    if (this.host && this.host.isConnected && this.shadow) return;
    document.getElementById(HOST_ID)?.remove();
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.dataset.gpTheme = resolveGeminiTheme();
    host.style.position = 'fixed';
    host.style.zIndex = '2147483635';
    host.style.display = 'none';
    host.style.pointerEvents = 'auto';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        ${SURFACE_THEME_CSS}
        :host {
          font-family: ${UI_FONT_STACK};
        }
        .gp-meter {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          height: 24px;
          padding: 0 9px;
          border-radius: 999px;
          border: 1px solid var(--gp-border);
          background: var(--gp-surface);
          color: var(--gp-muted);
          font-size: 11px;
          font-variant-numeric: tabular-nums;
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
          opacity: 0.92;
        }
        .gp-meter-save {
          border: none;
          background: color-mix(in srgb, var(--gp-accent) 14%, transparent);
          color: var(--gp-accent);
          border-radius: 999px;
          padding: 1px 7px;
          font-family: inherit;
          font-size: 10.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .gp-meter-save:hover {
          background: color-mix(in srgb, var(--gp-accent) 24%, transparent);
        }
      </style>
      <div class="gp-meter">
        <span class="gp-meter-text"></span>
        <button type="button" class="gp-meter-save" title="Save current draft to Prompt Library">+ Save prompt</button>
      </div>
    `;

    shadow.querySelector('.gp-meter-save')?.addEventListener('mousedown', (e) => e.preventDefault());
    shadow.querySelector('.gp-meter-save')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const composer = findComposer();
      const draft = composer ? getComposerPlainText(composer).trim() : '';
      if (draft) this.onSaveAsPrompt?.(draft);
    });

    observeGeminiTheme((theme) => {
      host.dataset.gpTheme = theme;
    });
    document.body.appendChild(host);
    this.host = host;
    this.shadow = shadow;
  }

  private sync(): void {
    const composer = findComposer();
    if (!composer || !composer.isConnected) {
      if (this.host) this.host.style.display = 'none';
      return;
    }
    const text = getComposerPlainText(composer).trim();
    if (!text) {
      if (this.host) this.host.style.display = 'none';
      return;
    }
    const rect = composer.getBoundingClientRect();
    if (rect.width < 80 || rect.height < 10) {
      if (this.host) this.host.style.display = 'none';
      return;
    }

    this.ensureMounted();
    if (!this.host || !this.shadow) return;

    const stats = computeComposerStats(text);
    const label = this.shadow.querySelector<HTMLElement>('.gp-meter-text');
    if (label) {
      label.textContent = `~${stats.tokens} tok · ${stats.words}w`;
    }
    const rightOffset = Math.max(16, window.innerWidth - rect.right);
    const bottomOffset = Math.max(16, window.innerHeight - rect.top + 6);
    this.host.style.right = `${Math.round(rightOffset)}px`;
    this.host.style.bottom = `${Math.round(bottomOffset)}px`;
    this.host.style.display = 'block';
  }
}

const meterController = new ComposerMeterController();

export function initComposerMeter(options: { onSaveAsPrompt: (draft: string) => void }): void {
  meterController.install(options);
}
