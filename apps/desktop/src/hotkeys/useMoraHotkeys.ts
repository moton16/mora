import type { MpackTargetType } from '@mora/core/mpack';
import { useEffect } from 'react';
import { playDesktopAudio } from '../platform/audioPlayer.ts';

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
  onLookup?: () => void;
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
      if (e.repeat || e.isComposing) {
        return;
      }

      // Allow Ctrl/Cmd+K global lookup even from non-IME focus (unless modal-locked without lookup handler)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        if (handlers.onLookup) {
          e.preventDefault();
          handlers.onLookup();
        }
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) {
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

export function speakWordSample(
  text: string,
  accent: 'us' | 'uk',
  opts?: { targetType?: MpackTargetType; targetId?: number | null },
): void {
  void playDesktopAudio({
    text,
    accent,
    targetType: opts?.targetType,
    targetId: opts?.targetId,
  });
}
