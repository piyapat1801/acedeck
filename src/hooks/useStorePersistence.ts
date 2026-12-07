/* ── Store Hydration, Debounced Auto-Save & Settings Persistence Hook ── */

import { useState, useRef, useCallback, useEffect } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore, Settings } from '@/types';
import type { Action } from '@/state/storeReducer';
import { fetchStore, postStore } from '@/api/acedeckApi';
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
  const inFlightSaveRef = useRef<Promise<Response> | null>(null);

  const skipNextSave = useCallback(() => {
    skipNextSaveRef.current = true;
  }, []);

  const hasPendingSave = useCallback(() => {
    return Boolean(saveTimer.current || inFlightSaveRef.current);
  }, []);

  const runSerializedSave = useCallback(async (payload: AppStore): Promise<Response> => {
    while (inFlightSaveRef.current) {
      try {
        await inFlightSaveRef.current;
      } catch {
        // Prior save error handled by its caller; continue with latest payload
      }
    }
    const req = postStore(payload);
    inFlightSaveRef.current = req;
    try {
      return await req;
    } finally {
      if (inFlightSaveRef.current === req) {
        inFlightSaveRef.current = null;
      }
    }
  }, []);

  /* ── Load store on mount ── */
  const fetchInitialStore = useCallback(async () => {
    setIsLoadingStore(true);
    setLoadError(null);
    try {
      const data = await fetchStore();
      clearTimeout(saveTimer.current);
      saveTimer.current = undefined;
      isHydrated.current = true;
      skipNextSaveRef.current = true;
      dispatch({ type: 'SET_STORE', store: data });
    } catch {
      setLoadError('ไม่สามารถโหลดข้อมูลจากเซิร์ฟเวอร์ได้ กรุณาตรวจสอบว่าเซิร์ฟเวอร์ทำงานอยู่');
      isHydrated.current = true;
    } finally {
      setIsLoadingStore(false);
    }
  }, [dispatch]);

  useEffect(() => {
    void fetchInitialStore();
  }, [fetchInitialStore]);

  /* ── Flush pending debounced save immediately (before server-side syncs) ── */
  const flushStoreNow = useCallback(async () => {
    if (!isHydrated.current) return;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = undefined;
      try {
        const res = await runSerializedSave(storeRef.current);
        if (!res.ok) {
          notify('บันทึกข้อมูลไม่สำเร็จ (ข้อมูลไม่ถูกต้อง)', 'error');
        }
      } catch {
        notify('บันทึกข้อมูลลงเซิร์ฟเวอร์ไม่สำเร็จ', 'error');
      }
    } else if (inFlightSaveRef.current) {
      try {
        await inFlightSaveRef.current;
      } catch {
        // Error notification handled by the in-flight caller
      }
    }
  }, [notify, runSerializedSave, storeRef]);

  /* ── Debounced auto-save on client-originated store mutations ── */
  useEffect(() => {
    if (!isHydrated.current) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = undefined;
      runSerializedSave(storeRef.current)
        .then(res => {
          if (!res.ok) {
            notify('บันทึกข้อมูลไม่สำเร็จ (ข้อมูลไม่ถูกต้อง)', 'error');
          }
        })
        .catch(() => notify('บันทึกข้อมูลอัตโนมัติไม่สำเร็จ', 'error'));
    }, 1000);
  }, [store, notify, runSerializedSave, storeRef]);

  useEffect(() => {
    return () => {
      clearTimeout(saveTimer.current);
    };
  }, []);

  /* ── Settings Save -> Immediate Store Persist & Engine Re-Poll ── */
  const handleSaveSettings = useCallback(
    async (nextSettings: Settings): Promise<boolean> => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = undefined;
      }
      const nextStore: AppStore = {
        ...storeRef.current,
        settings: { ...storeRef.current.settings, ...nextSettings },
      };

      try {
        const res = await runSerializedSave(nextStore);
        if (!res.ok) {
          notify('บันทึกข้อมูลไม่สำเร็จ (ข้อมูลไม่ถูกต้อง)', 'error');
          return false;
        }
      } catch {
        notify('บันทึกข้อมูลลงเซิร์ฟเวอร์ไม่สำเร็จ', 'error');
        return false;
      }

      storeRef.current = nextStore;
      skipNextSaveRef.current = true;
      dispatch({ type: 'UPDATE_SETTINGS', settings: nextSettings });
      notify('บันทึกการตั้งค่าแล้ว', 'info');

      await pollEngineStatus(nextSettings.engineHost, nextSettings.enginePort);
      return true;
    },
    [dispatch, notify, pollEngineStatus, runSerializedSave, storeRef]
  );

  return {
    isLoadingStore,
    loadError,
    fetchInitialStore,
    flushStoreNow,
    skipNextSave,
    hasPendingSave,
    handleSaveSettings,
  };
}
