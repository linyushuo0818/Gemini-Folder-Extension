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

export function getOpenReviewPromptCardHeight(doc: Document = document): number {
  const reviewCard = doc.getElementById(HOST_ID)?.shadowRoot?.querySelector<HTMLElement>('.gp-review-card');
  if (reviewCard?.dataset.open !== 'true') return 0;
  const { height } = reviewCard.getBoundingClientRect();
  return height > 0 ? height : 0;
}

// 严格对齐 projectsPanel / prompt modal 的表面层级、超椭圆嵌套圆角与标题规范。
const CARD_CSS = `
  ${SURFACE_THEME_CSS}
  :host {
    position: fixed;
    inset-inline-end: 20px;
    bottom: 20px;
    z-index: 2147483645;
    pointer-events: none;
    font-family: var(--gp-font-sans);
    -webkit-font-smoothing: antialiased;
  }
  .gp-review-card,
  .gp-review-card * {
    box-sizing: border-box;
  }
  .gp-review-card {
    pointer-events: auto;
    width: min(416px, calc(100vw - 32px));
    background: var(--gp-surface);
    color: var(--gp-fg);
    border: .5px solid var(--gp-border);
    border-radius: var(--gp-radius-prompt-modal);
    corner-shape: var(--gp-corner-shape);
    box-shadow: var(--gp-shadow-menu);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    opacity: 0;
    transform: translateY(10px) scale(.985);
    transition: opacity 180ms ease, transform 220ms cubic-bezier(.22, 1, .36, 1);
  }
  .gp-review-card[data-open="true"] {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
  .gp-review-content {
    padding: 16px 14px 16px 20px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .gp-review-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .gp-review-title {
    margin: 0;
    font-family: var(--gp-font-sans);
    font-size: 18px;
    line-height: 24px;
    font-weight: 700;
    letter-spacing: normal;
    text-rendering: optimizeLegibility;
    -webkit-font-smoothing: antialiased;
    color: var(--gp-fg);
  }
  .gp-review-body {
    margin: 0;
    padding-inline-end: 10px;
    font-size: 13px;
    line-height: 1.5;
    color: var(--gp-fg-secondary);
  }
  .gp-review-close {
    flex: 0 0 30px;
    width: 30px;
    height: 30px;
    margin-top: -2px;
    border: 0;
    border-radius: var(--gp-radius-circle);
    background: transparent;
    color: var(--gp-fg-tertiary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color var(--gp-transition), color var(--gp-transition);
  }
  .gp-review-close:hover {
    background: var(--gp-bg-hover);
    color: var(--gp-fg);
  }
  .gp-review-footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 8px 10px;
    padding: var(--gp-prompt-footer-inset);
    border-top: 1px solid var(--gp-border);
    background: var(--gp-surface-footer);
  }
  .gp-review-never {
    border: 0;
    background: transparent;
    color: var(--gp-fg-tertiary);
    font-family: var(--gp-font-sans);
    font-size: 12px;
    font-weight: 500;
    line-height: 1;
    margin-inline-end: auto;
    padding: 6px;
    border-radius: var(--gp-radius-segmented-item);
    corner-shape: var(--gp-corner-shape);
    cursor: pointer;
    white-space: nowrap;
    transition: color var(--gp-transition);
  }
  .gp-review-never:hover {
    color: var(--gp-fg-secondary);
  }
  .gp-review-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: flex-end;
    max-width: 100%;
  }
  .gp-review-btn {
    height: var(--gp-prompt-action-height);
    border-radius: var(--gp-radius-control);
    corner-shape: var(--gp-corner-shape);
    font-family: var(--gp-font-sans);
    font-size: 13px;
    line-height: 1;
    padding: 0 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    white-space: nowrap;
    box-shadow: none;
    transition: background-color var(--gp-transition), border-color var(--gp-transition), color var(--gp-transition), opacity var(--gp-transition);
  }
  .gp-review-btn-secondary {
    border: 1px solid var(--gp-border);
    background: transparent;
    color: var(--gp-fg-secondary);
    font-weight: 500;
  }
  .gp-review-btn-secondary:hover {
    background: var(--gp-bg-hover);
    color: var(--gp-fg);
  }
  .gp-review-btn-primary {
    border: 1px solid var(--gp-accent);
    background: var(--gp-accent);
    color: var(--gp-accent-fg);
    font-weight: 600;
    padding: 0 16px;
  }
  .gp-review-btn-primary:hover {
    opacity: .88;
  }
  .gp-review-btn:focus-visible,
  .gp-review-close:focus-visible,
  .gp-review-never:focus-visible {
    outline: 2px solid var(--gp-focus);
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .gp-review-card, .gp-review-btn, .gp-review-close, .gp-review-never {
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

  const content = document.createElement('div');
  content.className = 'gp-review-content';

  const header = document.createElement('div');
  header.className = 'gp-review-header';

  const title = document.createElement('h2');
  title.className = 'gp-review-title';
  title.textContent = t('reviewPromptTitle', 'Enjoying Projects for Gemini?');

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'gp-review-close';
  closeBtn.setAttribute('aria-label', t('reviewPromptCloseAria', 'Dismiss'));
  closeBtn.innerHTML = renderUiIcon('x', 16);

  header.append(title, closeBtn);

  const body = document.createElement('p');
  body.className = 'gp-review-body';
  body.textContent = t(
    'reviewPromptBody',
    'A quick rating helps more people discover this extension — or let us know if anything can be improved.'
  );

  content.append(header, body);

  const footer = document.createElement('div');
  footer.className = 'gp-review-footer';

  const neverBtn = document.createElement('button');
  neverBtn.type = 'button';
  neverBtn.className = 'gp-review-never';
  neverBtn.textContent = t('reviewPromptNeverCta', "Don't ask again");

  const actionRow = document.createElement('div');
  actionRow.className = 'gp-review-actions';

  const feedbackBtn = document.createElement('button');
  feedbackBtn.type = 'button';
  feedbackBtn.className = 'gp-review-btn gp-review-btn-secondary';
  feedbackBtn.textContent = t('reviewPromptFeedbackCta', 'Share feedback');

  const rateBtn = document.createElement('button');
  rateBtn.type = 'button';
  rateBtn.className = 'gp-review-btn gp-review-btn-primary';
  rateBtn.textContent = t('reviewPromptRateCta', 'Leave a rating');

  actionRow.append(feedbackBtn, rateBtn);
  footer.append(neverBtn, actionRow);

  card.append(content, footer);
  shadow.appendChild(card);

  let closed = false;
  const previousActiveElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const stopThemeObserver = observeGeminiTheme((mode) => {
    host.classList.toggle('dark', mode === 'dark');
    host.dataset.gpTheme = mode;
  });

  function dismissVisually(restoreFocus = false): boolean {
    if (closed) return false;
    closed = true;
    card.inert = true;
    stopThemeObserver();
    if (restoreFocus && previousActiveElement?.isConnected) previousActiveElement.focus({ preventScroll: true });
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    card.removeAttribute('data-open');
    if (reduced) host.remove();
    else window.setTimeout(() => host.remove(), 220);
    return true;
  }

  function finish(callback: () => void, restoreFocus = false) {
    if (dismissVisually(restoreFocus)) callback();
  }

  rateBtn.addEventListener('click', () => finish(actions.onRate));
  feedbackBtn.addEventListener('click', () => finish(actions.onFeedback));
  closeBtn.addEventListener('click', () => finish(() => actions.onDismiss(false)));
  neverBtn.addEventListener('click', () => finish(() => actions.onDismiss(true)));
  card.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    finish(() => actions.onDismiss(false), true);
  });

  (document.body ?? document.documentElement).appendChild(host);
  window.requestAnimationFrame(() => {
    if (!closed) card.dataset.open = 'true';
  });

  return () => { dismissVisually(false); };
}
