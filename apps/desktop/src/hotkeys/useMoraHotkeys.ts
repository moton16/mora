import { useEffect } from 'react';

export interface HotkeyHandlers {
  onDigit?: (digit: 1 | 2 | 3 | 4) => void;
  onSpace?: () => void;
  onEnter?: () => void;
  onQ?: () => void;
  onW?: () => void;
  onE?: () => void;
  onD?: () => void;
  onF?: () => void;
  onS?: () => void;
  onP?: () => void;
  onEsc?: () => void;
  onQuestion?: () => void;
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return false;
}

/**
 * Keyboard router with editable/IME guard, modal lock, and key-repeat isolation.
 */
export function useMoraHotkeys(handlers: HotkeyHandlers, modalLocked = false): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      const active = document.activeElement;
      if (isEditableElement(active)) {
        if (e.key === 'Escape' && active instanceof HTMLElement) {
          active.blur();
        }
        return;
      }

      if (e.key === 'Escape') {
        handlers.onEsc?.();
        return;
      }

      if (modalLocked) {
        return;
      }

      if (e.key === '?') {
        handlers.onQuestion?.();
        return;
      }

      if (e.key === ' ') {
        if (handlers.onSpace) {
          e.preventDefault();
          handlers.onSpace();
        }
        return;
      }

      if (e.key === 'Enter') {
        if (handlers.onEnter) {
          e.preventDefault();
          handlers.onEnter();
        }
        return;
      }

      if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4') {
        handlers.onDigit?.(Number(e.key) as 1 | 2 | 3 | 4);
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === 'q') handlers.onQ?.();
      else if (lower === 'w') handlers.onW?.();
      else if (lower === 'e') handlers.onE?.();
      else if (lower === 'd') handlers.onD?.();
      else if (lower === 'f') handlers.onF?.();
      else if (lower === 's') handlers.onS?.();
      else if (lower === 'p') handlers.onP?.();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handlers, modalLocked]);
}

export function speakWordSample(text: string, accent: 'us' | 'uk'): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = accent === 'uk' ? 'en-GB' : 'en-US';
    utter.rate = 0.94;
    window.speechSynthesis.speak(utter);
  } catch {
    // Graceful no-op when headless or speech engine unavailable
  }
}
