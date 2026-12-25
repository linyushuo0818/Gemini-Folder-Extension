import { hideSurface, MOTION_EASE, shouldAnimateMotion, showSurface } from '../motion';

export interface ToastAction {
  label: string;
  onAction: () => void;
}

export interface ToastOptions {
  getBottomObstacleHeight?: () => number;
}

export function createToast(layer: HTMLElement, options: ToastOptions = {}) {
  const toast = document.createElement('div');
  toast.className = 'gp-toast';
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  toast.setAttribute('aria-atomic', 'true');
  layer.appendChild(toast);
  let timeoutId: number | null = null;
  let currentDuration = 2200;
  let pointerHovering = false;
  let focusInside = false;

  function clearTimer() {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
      timeoutId = null;
    }
  }

  function scheduleHide(delayMs = currentDuration) {
    clearTimer();
    if (pointerHovering || focusInside) return;
    timeoutId = window.setTimeout(() => {
      timeoutId = null;
      hideSurface(toast);
    }, delayMs);
  }

  toast.addEventListener('mouseenter', () => {
    pointerHovering = true;
    clearTimer();
  });
  toast.addEventListener('mouseleave', () => {
    pointerHovering = false;
    if (toast.dataset.gpMotionState === 'open') scheduleHide(1400);
  });
  toast.addEventListener('focusin', () => {
    focusInside = true;
    clearTimer();
  });
  toast.addEventListener('focusout', () => {
    focusInside = false;
    if (toast.dataset.gpMotionState === 'open') scheduleHide(1400);
  });

  function show(message: string, action?: ToastAction) {
    const wasOpen = toast.dataset.gpMotionState === 'open';
    toast.replaceChildren();
    const copy = document.createElement('span');
    copy.textContent = message;
    toast.appendChild(copy);

    if (action) {
      let invoked = false;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'gp-toast-action';
      button.textContent = action.label;
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (invoked) return;
        invoked = true;
        hide();
        action.onAction();
      });
      toast.appendChild(button);
    }

    currentDuration = action ? 4500 : 2200;
    const obstacleHeight = options.getBottomObstacleHeight?.() ?? 0;
    if (obstacleHeight > 0) {
      const offset = Math.min(Math.ceil(obstacleHeight + 32), Math.max(24, window.innerHeight - 64));
      toast.style.bottom = `${offset}px`;
    } else {
      toast.style.bottom = '';
    }
    showSurface(toast, 'toast', 'inline-flex');
    if (wasOpen && shouldAnimateMotion()) {
      toast.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.028)' }, { transform: 'scale(1)' }],
        { duration: 180, easing: MOTION_EASE }
      );
    }
    scheduleHide(currentDuration);
  }

  function hide() {
    clearTimer();
    pointerHovering = false;
    focusInside = false;
    hideSurface(toast);
  }

  return { show, hide, isOpen: () => toast.dataset.gpMotionState === 'open' };
}
