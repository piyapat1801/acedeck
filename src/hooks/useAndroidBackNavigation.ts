/* ── Android Native StatusBar & Hardware/Gesture Back Button Overlay Stack Hook ── */

import { useRef, useEffect } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { Action } from '@/state/storeReducer';
import { isNativeAndroid } from '@/native/platform';

interface UseAndroidBackNavigationParams {
  hlsOpen: boolean;
  showDiscover: boolean;
  showSources: boolean;
  showSettings: boolean;
  showSchedule: boolean;
  mobileNavOpen: boolean;
  hasSearch: boolean;
  scheduleNestedBackRef: MutableRefObject<(() => boolean) | null>;
  closeHlsPlayer: () => void;
  setShowDiscover: (open: boolean) => void;
  setMobileNavOpen: (open: boolean) => void;
  dispatch: Dispatch<Action>;
}

export function useAndroidBackNavigation({
  hlsOpen,
  showDiscover,
  showSources,
  showSettings,
  showSchedule,
  mobileNavOpen,
  hasSearch,
  scheduleNestedBackRef,
  closeHlsPlayer,
  setShowDiscover,
  setMobileNavOpen,
  dispatch,
}: UseAndroidBackNavigationParams) {
  const backStateRef = useRef({
    hlsOpen,
    showDiscover,
    showSources,
    showSettings,
    showSchedule,
    mobileNavOpen,
    hasSearch,
  });
  backStateRef.current = {
    hlsOpen,
    showDiscover,
    showSources,
    showSettings,
    showSchedule,
    mobileNavOpen,
    hasSearch,
  };

  useEffect(() => {
    if (!isNativeAndroid()) return;
    let disposed = false;
    let removeBackListener: (() => Promise<void>) | null = null;

    void (async () => {
      try {
        const [{ App: CapApp }, { StatusBar, Style }] = await Promise.all([
          import('@capacitor/app'),
          import('@capacitor/status-bar'),
        ]);
        if (disposed) return;

        await StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
        await StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
        await StatusBar.setBackgroundColor({ color: '#09090b' }).catch(() => {});

        const handle = await CapApp.addListener('backButton', () => {
          const openMenu = document.querySelector('[data-radix-menu-content]');
          if (openMenu) {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            return;
          }
          const cur = backStateRef.current;
          if (cur.hlsOpen) {
            closeHlsPlayer();
          } else if (cur.showDiscover) {
            setShowDiscover(false);
          } else if (cur.showSources) {
            dispatch({ type: 'SHOW_SOURCES', show: false });
          } else if (cur.showSettings) {
            dispatch({ type: 'SHOW_SETTINGS', show: false });
          } else if (scheduleNestedBackRef.current?.()) {
            return;
          } else if (cur.showSchedule) {
            dispatch({ type: 'SHOW_SCHEDULE', show: false });
          } else if (cur.mobileNavOpen) {
            setMobileNavOpen(false);
          } else if (cur.hasSearch) {
            dispatch({ type: 'SET_SEARCH', query: '' });
          } else {
            void CapApp.minimizeApp();
          }
        });
        if (disposed) {
          await handle.remove();
        } else {
          removeBackListener = () => handle.remove();
        }
      } catch {
        // Ignore if Capacitor native plugins are unavailable
      }
    })();

    return () => {
      disposed = true;
      if (removeBackListener) {
        void removeBackListener();
      }
    };
  }, [closeHlsPlayer, dispatch, scheduleNestedBackRef, setMobileNavOpen, setShowDiscover]);
}
