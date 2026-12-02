/* ── Source Sync, Schedule Sync, Curate & Presets Actions Hook ── */

import { useState, useCallback } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore } from '@/types';
import type { Action } from '@/state/storeReducer';
import {
  curateStore,
  fetchPresets,
  fetchStore,
  syncAllSources,
  syncSchedule,
  syncSingleSource,
} from '@/api/acedeckApi';
import type { NotifyFn } from './useToast';

interface UseSyncActionsParams {
  storeRef: MutableRefObject<AppStore>;
  dispatch: Dispatch<Action>;
  flushStoreNow: () => Promise<void>;
  skipNextSave: () => void;
  notify: NotifyFn;
}

export function useSyncActions({
  storeRef,
  dispatch,
  flushStoreNow,
  skipNextSave,
  notify,
}: UseSyncActionsParams) {
  const [syncing, setSyncing] = useState(false);
  const [syncingSchedule, setSyncingSchedule] = useState(false);

  /* ── Sync All ── */
  const handleSyncAll = useCallback(async () => {
    setSyncing(true);
    try {
      await flushStoreNow();
      const data = await syncAllSources();
      skipNextSave();
      dispatch({ type: 'SET_CHANNELS', channels: data.channels });
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      if (Array.isArray(data.sources)) {
        dispatch({ type: 'SET_SOURCES', sources: data.sources });
      } else {
        const storeRes = await fetchStore();
        if (Array.isArray(storeRes.sources)) dispatch({ type: 'SET_SOURCES', sources: storeRes.sources });
      }
      const okCount = data.results.filter(r => r.status === 'ok').length;
      notify(`ซิงค์เสร็จสิ้น (${okCount}/${data.results.length} แหล่งข้อมูล)`, 'info');
    } catch {
      notify('ซิงค์แหล่งข้อมูลไม่สำเร็จ กรุณาลองใหม่', 'error');
    } finally {
      setSyncing(false);
    }
  }, [dispatch, flushStoreNow, notify, skipNextSave]);

  /* ── Sync Live Sports Schedule ── */
  const handleSyncSchedule = useCallback(async () => {
    setSyncingSchedule(true);
    try {
      await flushStoreNow();
      const data = await syncSchedule();
      if (Array.isArray(data.events)) {
        skipNextSave();
        dispatch({ type: 'SET_SCHEDULE', schedule: data.events });
        notify(`อัปเดตตารางแข่งแล้ว (${data.events.length} รายการ)`, 'info');
      }
    } catch {
      notify('ดึงตารางแข่งไม่สำเร็จ กรุณาลองใหม่', 'error');
    } finally {
      setSyncingSchedule(false);
    }
  }, [dispatch, flushStoreNow, notify, skipNextSave]);

  /* ── Purge Junk Channels from Store ── */
  const handlePurgeJunk = useCallback(async () => {
    try {
      await flushStoreNow();
      const data = await curateStore(true);
      skipNextSave();
      if (data.channels) dispatch({ type: 'SET_CHANNELS', channels: data.channels });
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      return {
        purged: data.stats?.purged ?? 0,
        remaining: Object.keys(data.channels || {}).length,
      };
    } catch {
      notify('ล้างช่องขยะไม่สำเร็จ', 'error');
      return null;
    }
  }, [dispatch, flushStoreNow, notify, skipNextSave]);

  /* ── Sync One ── */
  const handleSyncOne = useCallback(
    async (sourceId: string) => {
      try {
        await flushStoreNow();
        const data = await syncSingleSource(sourceId);
        skipNextSave();
        if (data.channels) dispatch({ type: 'SET_CHANNELS', channels: data.channels });
        if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
        if (Array.isArray(data.sources)) {
          dispatch({ type: 'SET_SOURCES', sources: data.sources });
        }
        if (data.result?.status === 'ok') {
          notify(`ซิงค์สำเร็จ (พบ ${data.result.extractedCount} รายการ)`, 'info');
        } else {
          notify(`ซิงค์ไม่สำเร็จ: ${data.result?.error || data.result?.status || 'Error'}`, 'error');
        }
      } catch {
        notify('ซิงค์แหล่งข้อมูลไม่สำเร็จ', 'error');
      }
    },
    [dispatch, flushStoreNow, notify, skipNextSave]
  );

  /* ── Restore Verified Presets ── */
  const handleRestorePresets = useCallback(async () => {
    try {
      const presets = await fetchPresets();
      const existingIds = new Set(storeRef.current.sources.map(s => s.id));
      const existingUrls = new Set(storeRef.current.sources.map(s => s.url));
      let added = 0;
      for (const preset of presets) {
        const hasKeywords = Boolean(preset.keywords?.length);
        const isDuplicate = hasKeywords
          ? existingIds.has(preset.id)
          : existingIds.has(preset.id) || existingUrls.has(preset.url);
        if (!isDuplicate) {
          dispatch({ type: 'ADD_SOURCE', source: preset });
          existingIds.add(preset.id);
          if (!hasKeywords) existingUrls.add(preset.url);
          added++;
        }
      }
      notify(
        added > 0 ? `เพิ่มแหล่งข้อมูลแนะนำ ${added} รายการแล้ว` : 'มีแหล่งข้อมูลแนะนำครบทั้งหมดแล้ว',
        'info'
      );
    } catch {
      notify('โหลดแหล่งข้อมูลแนะนำไม่สำเร็จ', 'error');
    }
  }, [dispatch, notify, storeRef]);

  return {
    syncing,
    syncingSchedule,
    handleSyncAll,
    handleSyncOne,
    handleSyncSchedule,
    handlePurgeJunk,
    handleRestorePresets,
  };
}
