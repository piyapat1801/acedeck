/* ── Store Hydration, Debounced Auto-Save, Settings & Backup Persistence Hook ── */

import { useState, useRef, useCallback, useEffect } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore, Channel, Settings } from '@/types';
import { defaultStore } from '@/state/storeReducer';
import type { Action } from '@/state/storeReducer';
import { fetchStore, postStore } from '@/api/acedeckApi';
import {
  isPlainObject,
  sanitizeChannelsMap,
  sanitizeHiddenChannels,
} from '../../shared/validation.mjs';
import type { NotifyFn } from './useToast';

interface UseStorePersistenceParams {
  store: AppStore;
  storeRef: MutableRefObject<AppStore>;
  dispatch: Dispatch<Action>;
  notify: NotifyFn;
  pollEngineStatus: (hostOverride?: string, portOverride?: number) => Promise<void>;
}

export function useStorePersistence({
  store,
  storeRef,
  dispatch,
  notify,
  pollEngineStatus,
}: UseStorePersistenceParams) {
  const [isLoadingStore, setIsLoadingStore] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const isHydrated = useRef(false);
  const skipNextSaveRef = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  const inFlightSaveRef = useRef<Promise<void> | null>(null);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const clearPendingSaveTimer = useCallback(() => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = undefined;
    }
  }, []);

  const skipNextSave = useCallback(() => {
    clearPendingSaveTimer();
    skipNextSaveRef.current = true;
  }, [clearPendingSaveTimer]);

  const hasPendingSave = useCallback(() => {
    return Boolean(saveTimer.current || inFlightSaveRef.current);
  }, []);

  /* ── Load store on mount (guarded against overlapping retries / unmount) ── */
  const fetchInitialStore = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;

    setIsLoadingStore(true);
    setLoadError(null);
    try {
      const data = await fetchStore(controller.signal);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      clearPendingSaveTimer();
      isHydrated.current = true;
      skipNextSaveRef.current = true;
      dispatch({ type: 'SET_STORE', store: data });
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setLoadError('ไม่สามารถโหลดข้อมูลจากเซิร์ฟเวอร์ได้ กรุณาตรวจสอบว่าเซิร์ฟเวอร์ทำงานอยู่');
      isHydrated.current = true;
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
      }
      if (mountedRef.current && seq === loadSeqRef.current) {
        setIsLoadingStore(false);
      }
    }
  }, [clearPendingSaveTimer, dispatch]);

  useEffect(() => {
    mountedRef.current = true;
    void fetchInitialStore();
    return () => {
      mountedRef.current = false;
      loadAbortRef.current?.abort();
    };
  }, [fetchInitialStore]);

  const enqueueSave = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const prev = inFlightSaveRef.current;
    const run = (prev ? prev.catch(() => {}) : Promise.resolve()).then(task);
    const tracked = run.then(() => undefined, () => undefined);
    inFlightSaveRef.current = tracked;
    tracked.finally(() => {
      if (inFlightSaveRef.current === tracked) {
        inFlightSaveRef.current = null;
      }
    });
    return run;
  }, []);

  const runTrackedSave = useCallback(
    (payload: AppStore, networkErrorMsg: string): Promise<void> => {
      return enqueueSave(async () => {
        try {
          const res = await postStore(payload);
          if (!res.ok && mountedRef.current) {
            notify('บันทึกข้อมูลไม่สำเร็จ (ข้อมูลไม่ถูกต้อง)', 'error');
          }
        } catch {
          if (mountedRef.current) {
            notify(networkErrorMsg, 'error');
          }
        }
      });
    },
    [enqueueSave, notify]
  );

  /* ── Flush pending debounced save & await any in-flight save (before server-side syncs) ── */
  const flushStoreNow = useCallback(async () => {
    if (!isHydrated.current) return;
    let guard = 0;
    while ((saveTimer.current || inFlightSaveRef.current) && guard++ < 5) {
      if (saveTimer.current) {
        clearPendingSaveTimer();
        await runTrackedSave(storeRef.current, 'บันทึกข้อมูลลงเซิร์ฟเวอร์ไม่สำเร็จ');
      } else if (inFlightSaveRef.current) {
        await inFlightSaveRef.current;
      }
    }
  }, [clearPendingSaveTimer, runTrackedSave, storeRef]);

  const scheduleAutoSave = useCallback(() => {
    clearPendingSaveTimer();
    saveTimer.current = setTimeout(() => {
      saveTimer.current = undefined;
      void runTrackedSave(storeRef.current, 'บันทึกข้อมูลอัตโนมัติไม่สำเร็จ');
    }, 1000);
  }, [clearPendingSaveTimer, runTrackedSave, storeRef]);

  /* ── Debounced auto-save on client-originated store mutations ── */
  useEffect(() => {
    if (!isHydrated.current) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      clearPendingSaveTimer();
      return;
    }
    scheduleAutoSave();
  }, [store, scheduleAutoSave, clearPendingSaveTimer]);

  /* ── Eagerly flush pending save on tab hidden (full payload, no 64KB keepalive cap) and fallback on pagehide ── */
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') return;
      if (!isHydrated.current || !saveTimer.current) return;
      clearPendingSaveTimer();
      void runTrackedSave(storeRef.current, 'บันทึกข้อมูลอัตโนมัติไม่สำเร็จ');
    };
    const handlePageHide = () => {
      if (!isHydrated.current || !saveTimer.current) return;
      clearPendingSaveTimer();
      postStore(storeRef.current, { keepalive: true }).catch(() => {});
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      clearPendingSaveTimer();
    };
  }, [clearPendingSaveTimer, runTrackedSave, storeRef]);

  /* ── Settings Save -> Persist FIRST before committing (never poisons auto-save on 400/error) ── */
  const handleSaveSettings = useCallback(
    async (nextSettings: Settings): Promise<boolean> => {
      const hadPendingSave = Boolean(saveTimer.current);
      clearPendingSaveTimer();

      return enqueueSave(async () => {
        clearPendingSaveTimer();
        const submittedBase = storeRef.current;
        const nextStore: AppStore = {
          ...submittedBase,
          settings: { ...submittedBase.settings, ...nextSettings },
        };

        let res: Response;
        try {
          res = await postStore(nextStore);
        } catch {
          if (hadPendingSave && !saveTimer.current) scheduleAutoSave();
          if (mountedRef.current) notify('บันทึกข้อมูลลงเซิร์ฟเวอร์ไม่สำเร็จ', 'error');
          return false;
        }

        if (!res.ok) {
          if (hadPendingSave && !saveTimer.current) scheduleAutoSave();
          if (mountedRef.current) notify('บันทึกข้อมูลไม่สำเร็จ (ข้อมูลไม่ถูกต้อง)', 'error');
          return false;
        }

        // If no concurrent mutation landed while postStore was in flight, avoid redundant auto-save;
        // otherwise let normal auto-save persist the merged state (latest channels/schedule + new settings).
        if (storeRef.current === submittedBase) {
          clearPendingSaveTimer();
          storeRef.current = nextStore;
          skipNextSaveRef.current = true;
        }
        dispatch({ type: 'UPDATE_SETTINGS', settings: nextSettings });
        if (mountedRef.current) notify('บันทึกการตั้งค่าแล้ว', 'info');

        void pollEngineStatus(nextSettings.engineHost, nextSettings.enginePort);
        return true;
      });
    },
    [clearPendingSaveTimer, dispatch, enqueueSave, notify, pollEngineStatus, scheduleAutoSave, storeRef]
  );

  /* ── Backup JSON Import -> Persist FIRST before committing & reporting success ── */
  const handleImportStore = useCallback(
    async (rawImport: AppStore): Promise<boolean> => {
      const hadPendingSave = Boolean(saveTimer.current);
      clearPendingSaveTimer();

      return enqueueSave(async () => {
        clearPendingSaveTimer();
        const rawSettings = isPlainObject(rawImport?.settings) ? rawImport.settings : {};
        const safeLastScheduleSyncAt =
          rawImport?.lastScheduleSyncAt === null ||
          (typeof rawImport?.lastScheduleSyncAt === 'string' &&
            rawImport.lastScheduleSyncAt.length <= 64)
            ? rawImport.lastScheduleSyncAt
            : undefined;
        const nextStore: AppStore = {
          ...defaultStore,
          ...(typeof rawImport?.storeVersion === 'number'
            ? { storeVersion: rawImport.storeVersion }
            : {}),
          ...(safeLastScheduleSyncAt !== undefined
            ? { lastScheduleSyncAt: safeLastScheduleSyncAt }
            : {}),
          settings: { ...defaultStore.settings, ...rawSettings },
          sources: Array.isArray(rawImport?.sources) ? rawImport.sources : [],
          channels: sanitizeChannelsMap<Record<string, Channel>>(rawImport?.channels),
          schedule: Array.isArray(rawImport?.schedule) ? rawImport.schedule : [],
          hiddenChannels: sanitizeHiddenChannels(rawImport?.hiddenChannels),
        };

        let res: Response;
        try {
          res = await postStore(nextStore);
        } catch {
          if (hadPendingSave && !saveTimer.current) scheduleAutoSave();
          if (mountedRef.current) notify('ไม่สามารถบันทึกข้อมูลสำรองลงเซิร์ฟเวอร์ได้', 'error');
          return false;
        }

        if (!res.ok) {
          if (hadPendingSave && !saveTimer.current) scheduleAutoSave();
          if (mountedRef.current) {
            notify('นำเข้าข้อมูลไม่สำเร็จ (ข้อมูลไม่ผ่านการตรวจสอบจากเซิร์ฟเวอร์)', 'error');
          }
          return false;
        }

        clearPendingSaveTimer();
        storeRef.current = nextStore;
        skipNextSaveRef.current = true;
        dispatch({ type: 'SET_STORE', store: nextStore });
        if (mountedRef.current) notify('นำเข้าข้อมูลสำรองเรียบร้อยแล้ว', 'info');

        void pollEngineStatus(nextStore.settings.engineHost, nextStore.settings.enginePort);
        return true;
      });
    },
    [clearPendingSaveTimer, dispatch, enqueueSave, notify, pollEngineStatus, scheduleAutoSave, storeRef]
  );

  return {
    isLoadingStore,
    loadError,
    fetchInitialStore,
    flushStoreNow,
    skipNextSave,
    hasPendingSave,
    handleSaveSettings,
    handleImportStore,
  };
}
