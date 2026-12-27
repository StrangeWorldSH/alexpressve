import { useEffect } from 'react';

function isEditableField(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const input = el as HTMLInputElement;
    const nonTextTypes = new Set([
      'button',
      'checkbox',
      'radio',
      'submit',
      'reset',
      'file',
      'range',
      'color',
      'hidden',
      'image',
    ]);
    return !nonTextTypes.has((input.type || 'text').toLowerCase());
  }
  return false;
}

/**
 * Adapts layout, fixed bottom bars, zoom offset, and active input scroll position
 * whenever the user opens a virtual keyboard or edits a text field on mobile/tablet/APK.
 */
export function useKeyboardViewportAdapter(): void {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const root = document.documentElement;
    let baselineHeight = window.innerHeight;
    let focusScrollTimers: number[] = [];
    let viewportScrollTimer: number | null = null;
    let blurTimer: number | null = null;

    const syncViewportMetrics = () => {
      const vv = window.visualViewport;
      const currentHeight = vv ? vv.height : window.innerHeight;
      const offsetTop = vv ? vv.offsetTop : 0;

      if (!isEditableField(document.activeElement) && currentHeight > baselineHeight) {
        baselineHeight = currentHeight;
      }

      const referenceHeight = Math.max(window.innerHeight, baselineHeight);
      const rawInset = Math.max(0, Math.round(referenceHeight - currentHeight - offsetTop));
      const keyboardInset = rawInset > 90 ? rawInset : 0;
      const activeInput = isEditableField(document.activeElement);
      const keyboardOpen = keyboardInset > 0 || activeInput;

      root.style.setProperty('--aev-keyboard-inset', `${keyboardInset}px`);
      root.style.setProperty('--aev-vvh', `${Math.round(currentHeight)}px`);
      root.style.setProperty('--aev-vv-offset-top', `${Math.round(offsetTop)}px`);
      root.classList.toggle('aev-keyboard-open', keyboardOpen);

      if (window.scrollX !== 0) {
        window.scrollTo({ left: 0, behavior: 'auto' });
      }
    };

    const centerActiveElement = (el: HTMLElement) => {
      if (typeof el.scrollIntoView === 'function') {
        try {
          // Avoid a long smooth-scroll animation competing with the keyboard opening animation.
          el.scrollIntoView({
            block: 'center',
            inline: 'nearest',
            behavior: 'auto',
          });
        } catch {
          el.scrollIntoView();
        }
      }
      if (window.scrollX !== 0) {
        window.scrollTo({ left: 0, behavior: 'auto' });
      }
    };

    const scrollFocusedFieldAfterKeyboardResize = (delay = 100) => {
      if (viewportScrollTimer !== null) window.clearTimeout(viewportScrollTimer);
      viewportScrollTimer = window.setTimeout(() => {
        viewportScrollTimer = null;
        const active = document.activeElement;
        if (!isEditableField(active)) return;
        syncViewportMetrics();
        window.requestAnimationFrame(() => {
          if (document.activeElement === active) centerActiveElement(active);
        });
      }, delay);
    };

    const handleFocusIn = (ev: FocusEvent) => {
      if (blurTimer !== null) {
        window.clearTimeout(blurTimer);
        blurTimer = null;
      }
      const target = ev.target instanceof Element ? ev.target : document.activeElement;
      if (!isEditableField(target)) return;

      syncViewportMetrics();
      window.requestAnimationFrame(() => centerActiveElement(target));
      // Mobile keyboards animate in stages; re-center after each likely settled state.
      focusScrollTimers.forEach((timer) => window.clearTimeout(timer));
      focusScrollTimers = [120, 320, 560].map((delay) =>
        window.setTimeout(() => {
          syncViewportMetrics();
          if (document.activeElement === target) centerActiveElement(target);
        }, delay)
      );
    };

    const handleFocusOut = () => {
      if (blurTimer !== null) window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        syncViewportMetrics();
      }, 120);
    };

    syncViewportMetrics();
    const vv = window.visualViewport;
    const handleViewportChange = () => {
      syncViewportMetrics();
      if (isEditableField(document.activeElement)) {
        scrollFocusedFieldAfterKeyboardResize(100);
      }
    };

    vv?.addEventListener('resize', handleViewportChange);
    vv?.addEventListener('scroll', handleViewportChange);
    window.addEventListener('resize', handleViewportChange);
    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('focusout', handleFocusOut, true);

    return () => {
      focusScrollTimers.forEach((timer) => window.clearTimeout(timer));
      if (viewportScrollTimer !== null) window.clearTimeout(viewportScrollTimer);
      if (blurTimer !== null) window.clearTimeout(blurTimer);
      vv?.removeEventListener('resize', handleViewportChange);
      vv?.removeEventListener('scroll', handleViewportChange);
      window.removeEventListener('resize', handleViewportChange);
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('focusout', handleFocusOut, true);
      root.classList.remove('aev-keyboard-open');
      root.style.removeProperty('--aev-keyboard-inset');
      root.style.removeProperty('--aev-vvh');
      root.style.removeProperty('--aev-vv-offset-top');
    };
  }, []);
}
