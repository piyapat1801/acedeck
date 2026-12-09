/* ── Global Keyboard Shortcuts Hook ('/' Focus Search & 'Escape' Clear) ── */

import { useEffect } from 'react';
import type { RefObject } from 'react';

interface UseKeyboardShortcutsParams {
  searchRef: RefObject<HTMLInputElement>;
  anyOverlayOpen: boolean;
  onClearSearch: () => void;
}

export function useKeyboardShortcuts({
  searchRef,
  anyOverlayOpen,
  onClearSearch,
}: UseKeyboardShortcutsParams) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName;
      if (
        e.key === '/' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !anyOverlayOpen &&
        tag !== 'INPUT' &&
        tag !== 'TEXTAREA' &&
        tag !== 'SELECT' &&
        !activeEl?.isContentEditable
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === 'Escape' && !anyOverlayOpen && document.activeElement === searchRef.current) {
        searchRef.current?.blur();
        onClearSearch();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [anyOverlayOpen, onClearSearch, searchRef]);
}
