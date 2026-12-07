import { t } from '../../shared/i18n';
import { SURFACE_THEME_CSS } from './surfaceTheme';
import { observeGeminiTheme } from './theme';
import { renderUiIcon } from './uiIcons';

export interface ReviewPromptCardActions {
  onRate: () => void;
  onFeedback: () => void;
  onDismiss: (permanent: boolean) => void;
}

const HOST_ID = 'gp-review-prompt-host';

const CARD_CSS = `
  ${SURFACE_THEME_CSS}
  :host {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 9998;
    pointer-events: none;
    font-family: var(--gp-font-sans);
  }
  .gp-review-card {
    pointer-events: auto;
    width: min(320px, calc(100vw - 32px));
    background: var(--gp-surface);
    color: var(--gp-fg);
    border: .5px solid var(--gp-border);
    border-radius: var(--gp-radius-lg);
    box-shadow: var(--gp-shadow-menu);
    padding: 14px 16px 13px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    opacity: 0;
    transform: translateY(8px) scale(.98);
    transition: opacity 180ms ease, transform 200ms cubic-bezier(.22, 1, .36, 1);
  }
  .gp-review-card[data-open="true"] {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
  .gp-review-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }
  .gp-review-title {
    margin: 0;
    font-size: 13.5px;
    font-weight: 600;
    line-height: 1.35;
    color: var(--gp-fg);
  }
  .gp-review-body {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--gp-fg-secondary);
  }
  .gp-review-close {
    flex: 0 0 auto;
    width: 24px;
    height: 24px;
    margin: -4px -6px 0 0;
    border: 0;
    border-radius: var(--gp-radius-pill);
    background: transparent;
    color: var(--gp-fg-tertiary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 140ms ease, color 140ms ease;
  }
  .gp-review-close:hover {
    background: var(--gp-bg-hover);
    color: var(--gp-fg);
  }
  .gp-review-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 2px;
  }
  .gp-review-btn {
    border-radius: var(--gp-radius-pill);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    line-height: 1;
    padding: 8px 12px;
    cursor: pointer;
    transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
  }
  .gp-review-btn-primary {
    border: 0;
    background: var(--gp-accent);
    color: var(--gp-accent-fg);
  }
  .gp-review-btn-primary:hover {
    opacity: .9;
  }
  .gp-review-btn-secondary {
    border: .5px solid var(--gp-button-border);
    background: transparent;
    color: var(--gp-fg);
  }
  .gp-review-btn-secondary:hover {
    background: var(--gp-bg-hover);
  }
  .gp-review-footer {
    display: flex;
    justify-content: flex-end;
    margin-top: -2px;
  }
  .gp-review-never {
    border: 0;
    background: transparent;
    color: var(--gp-fg-tertiary);
    font: inherit;
    font-size: 11.5px;
    padding: 2px 4px;
    border-radius: var(--gp-radius-xs);
    cursor: pointer;
  }
  .gp-review-never:hover {
    color: var(--gp-fg-secondary);
    text-decoration: underline;
  }
  .gp-review-btn:focus-visible,
  .gp-review-close:focus-visible,
  .gp-review-never:focus-visible {
    outline: 2px solid var(--gp-focus);
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .gp-review-card, .gp-review-btn, .gp-review-close {
      transition: none !important;
    }
  }
`;

export function showReviewPromptCard(actions: ReviewPromptCardActions): () => void {
  if (document.getElementById(HOST_ID)) {
    return () => undefined;
  }

  const host = document.createElement('div');
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = CARD_CSS;
  shadow.appendChild(style);

  const card = document.createElement('aside');
  card.className = 'gp-review-card';
  card.setAttribute('role', 'region');
  card.setAttribute('aria-label', t('reviewPromptTitle', 'Enjoying Projects for Gemini?'));

  const header = document.createElement('div');
  header.className = 'gp-review-header';

  const title = document.createElement('p');
  title.className = 'gp-review-title';
  title.textContent = t('reviewPromptTitle', 'Enjoying Projects for Gemini?');

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'gp-review-close';
  closeBtn.setAttribute('aria-label', t('reviewPromptCloseAria', 'Dismiss'));
  closeBtn.innerHTML = renderUiIcon('x', 15);

  header.append(title, closeBtn);

  const body = document.createElement('p');
  body.className = 'gp-review-body';
  body.textContent = t(
    'reviewPromptBody',
    'A quick rating helps more people discover this extension — or let us know if anything can be improved.'
  );

  const actionRow = document.createElement('div');
  actionRow.className = 'gp-review-actions';

  const rateBtn = document.createElement('button');
  rateBtn.type = 'button';
  rateBtn.className = 'gp-review-btn gp-review-btn-primary';
  rateBtn.textContent = t('reviewPromptRateCta', 'Leave a rating');

  const feedbackBtn = document.createElement('button');
  feedbackBtn.type = 'button';
  feedbackBtn.className = 'gp-review-btn gp-review-btn-secondary';
  feedbackBtn.textContent = t('reviewPromptFeedbackCta', 'Share feedback');

  actionRow.append(rateBtn, feedbackBtn);

  const footer = document.createElement('div');
  footer.className = 'gp-review-footer';

  const neverBtn = document.createElement('button');
  neverBtn.type = 'button';
  neverBtn.className = 'gp-review-never';
  neverBtn.textContent = t('reviewPromptNeverCta', "Don't ask again");
  footer.appendChild(neverBtn);

  card.append(header, body, actionRow, footer);
  shadow.appendChild(card);

  let closed = false;
  const stopThemeObserver = observeGeminiTheme((mode) => {
    host.classList.toggle('dark', mode === 'dark');
    host.dataset.gpTheme = mode;
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      teardown();
      actions.onDismiss(false);
    }
  };

  function teardown() {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKeyDown);
    stopThemeObserver();
    card.removeAttribute('data-open');
    window.setTimeout(() => host.remove(), 200);
  }

  rateBtn.addEventListener('click', () => {
    teardown();
    actions.onRate();
  });

  feedbackBtn.addEventListener('click', () => {
    teardown();
    actions.onFeedback();
  });

  closeBtn.addEventListener('click', () => {
    teardown();
    actions.onDismiss(false);
  });

  neverBtn.addEventListener('click', () => {
    teardown();
    actions.onDismiss(true);
  });

  window.addEventListener('keydown', onKeyDown);
  (document.body ?? document.documentElement).appendChild(host);
  window.requestAnimationFrame(() => {
    if (!closed) card.dataset.open = 'true';
  });

  return teardown;
}
