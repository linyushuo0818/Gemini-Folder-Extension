import { extractPromptVariables, fillPromptVariables } from '../../shared/prompts';
import { SURFACE_THEME_CSS } from '../ui/surfaceTheme';
import { resolveGeminiTheme } from '../ui/theme';
import { UI_FONT_STACK } from '../ui/typography';

const MODAL_HOST_ID = 'gp-prompt-vars-host';

/**
 * Prompts the user to fill in `{{variable}}` placeholders for a prompt template.
 * Resolves to the filled string, the raw string (if "Insert Raw" is clicked),
 * or `null` if cancelled.
 */
export function promptForTemplateVariables(
  title: string,
  content: string
): Promise<string | null> {
  const vars = extractPromptVariables(content);
  if (vars.length === 0) return Promise.resolve(content);

  document.getElementById(MODAL_HOST_ID)?.remove();

  return new Promise<string | null>((resolve) => {
    const host = document.createElement('div');
    host.id = MODAL_HOST_ID;
    host.dataset.gpTheme = resolveGeminiTheme();
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.zIndex = '2147483647';

    const shadow = host.attachShadow({ mode: 'open' });
    const escapeHtml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const fieldsHtml = vars.map((name, idx) => `
      <div class="gp-var-field">
        <label class="gp-var-label" for="gp-var-${idx}">{{${escapeHtml(name)}}}</label>
        <textarea class="gp-var-input" id="gp-var-${idx}" data-var-name="${escapeHtml(name)}" rows="2" placeholder="Enter ${escapeHtml(name)}…"></textarea>
      </div>
    `).join('');

    shadow.innerHTML = `
      <style>
        ${SURFACE_THEME_CSS}
        :host {
          font-family: ${UI_FONT_STACK};
        }
        .gp-var-backdrop {
          position: fixed;
          inset: 0;
          background: rgba(0, 0, 0, 0.48);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 16px;
        }
        .gp-var-card {
          width: min(500px, 100%);
          max-height: min(82vh, 640px);
          display: flex;
          flex-direction: column;
          border-radius: 18px;
          background: var(--gp-surface);
          border: 1px solid var(--gp-border);
          color: var(--gp-text);
          box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
          overflow: hidden;
        }
        .gp-var-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 14px 18px 12px;
          border-bottom: 1px solid var(--gp-border);
        }
        .gp-var-title {
          font-size: 15px;
          font-weight: 600;
          margin: 0;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .gp-var-sub {
          font-size: 12px;
          color: var(--gp-muted);
          margin-top: 2px;
        }
        .gp-var-close {
          border: none;
          background: transparent;
          color: var(--gp-muted);
          width: 30px;
          height: 30px;
          border-radius: 999px;
          font-size: 18px;
          cursor: pointer;
        }
        .gp-var-close:hover {
          background: var(--gp-hover);
          color: var(--gp-text);
        }
        .gp-var-body {
          padding: 14px 18px;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .gp-var-field {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .gp-var-label {
          font-size: 12px;
          font-weight: 600;
          color: var(--gp-accent);
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        }
        .gp-var-input {
          width: 100%;
          box-sizing: border-box;
          resize: vertical;
          min-height: 44px;
          padding: 8px 10px;
          border-radius: 10px;
          border: 1px solid var(--gp-border);
          background: var(--gp-input-bg, transparent);
          color: var(--gp-text);
          font-family: inherit;
          font-size: 13px;
          line-height: 1.45;
          outline: none;
        }
        .gp-var-input:focus {
          border-color: var(--gp-accent);
        }
        .gp-var-preview-label {
          font-size: 11px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: var(--gp-muted);
        }
        .gp-var-preview {
          padding: 10px 12px;
          border-radius: 10px;
          border: 1px solid var(--gp-border);
          background: color-mix(in srgb, var(--gp-hover) 55%, transparent);
          font-size: 12.5px;
          line-height: 1.5;
          white-space: pre-wrap;
          word-break: break-word;
          max-height: 130px;
          overflow-y: auto;
          color: var(--gp-text);
        }
        .gp-var-foot {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 12px 18px;
          border-top: 1px solid var(--gp-border);
        }
        .gp-var-foot-right {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .gp-var-btn {
          height: 34px;
          padding: 0 14px;
          border-radius: 999px;
          border: 1px solid var(--gp-border);
          background: transparent;
          color: var(--gp-text);
          font-family: inherit;
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
        }
        .gp-var-btn:hover {
          background: var(--gp-hover);
        }
        .gp-var-btn-primary {
          background: var(--gp-accent);
          border-color: var(--gp-accent);
          color: #ffffff;
        }
        .gp-var-btn-primary:hover {
          opacity: 0.92;
          background: var(--gp-accent);
        }
      </style>
      <div class="gp-var-backdrop">
        <div class="gp-var-card" role="dialog" aria-modal="true" aria-label="Fill prompt variables">
          <div class="gp-var-head">
            <div style="min-width:0">
              <h3 class="gp-var-title">${escapeHtml(title)}</h3>
              <div class="gp-var-sub">Fill in ${vars.length} template variable${vars.length === 1 ? '' : 's'} (Ctrl+Enter to insert)</div>
            </div>
            <button type="button" class="gp-var-close" aria-label="Close">×</button>
          </div>
          <div class="gp-var-body">
            ${fieldsHtml}
            <div>
              <div class="gp-var-preview-label">Preview</div>
              <div class="gp-var-preview"></div>
            </div>
          </div>
          <div class="gp-var-foot">
            <button type="button" class="gp-var-btn" data-action="raw">Insert raw</button>
            <div class="gp-var-foot-right">
              <button type="button" class="gp-var-btn" data-action="cancel">Cancel</button>
              <button type="button" class="gp-var-btn gp-var-btn-primary" data-action="insert">Insert</button>
            </div>
          </div>
        </div>
      </div>
    `;

    const inputs = Array.from(shadow.querySelectorAll<HTMLTextAreaElement>('.gp-var-input'));
    const previewEl = shadow.querySelector<HTMLElement>('.gp-var-preview')!;

    const collectValues = (): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const input of inputs) {
        const name = input.dataset.varName;
        if (name) out[name] = input.value;
      }
      return out;
    };

    const syncPreview = () => {
      previewEl.textContent = fillPromptVariables(content, collectValues());
    };
    syncPreview();

    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown, true);
      host.remove();
      resolve(value);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(null);
      } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        finish(fillPromptVariables(content, collectValues()));
      }
    };

    inputs.forEach((input) => input.addEventListener('input', syncPreview));
    shadow.querySelector('.gp-var-close')?.addEventListener('click', () => finish(null));
    shadow.querySelector('[data-action="cancel"]')?.addEventListener('click', () => finish(null));
    shadow.querySelector('[data-action="raw"]')?.addEventListener('click', () => finish(content));
    shadow.querySelector('[data-action="insert"]')?.addEventListener('click', () => {
      finish(fillPromptVariables(content, collectValues()));
    });
    shadow.querySelector('.gp-var-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) finish(null);
    });

    document.addEventListener('keydown', onKeyDown, true);
    document.body.appendChild(host);
    requestAnimationFrame(() => inputs[0]?.focus());
  });
}
