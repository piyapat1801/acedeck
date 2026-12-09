/* ── Source Sync, Per-Channel Backup Finder, Schedule Sync, Curate & Presets Actions Hook ── */

import { useState, useCallback, useRef } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore } from '@/types';
import type { Action } from '@/state/storeReducer';
import {
  curateStore,
  fetchPresets,
  fetchStore,
  findChannelBackups,
  syncAllSources,
  syncSchedule,
  syncSingleSource,
} from '@/api/acedeckApi';
import { reconcileServerChannelsWithLocalEdits } from '@/utils/channelReconcile';
import type { NotifyFn } from './useToast';

interface UseSyncActionsParams {
  storeRef: MutableRefObject<AppStore>;
  dispatch: Dispatch<Action>;
  flushStoreNow: () => Promise<void>;
  hasPendingSave: () => boolean;
  skipNextSave: () => void;
  notify: NotifyFn;
}

export function useSyncActions({
  storeRef,
  dispatch,
  flushStoreNow,
  hasPendingSave,
  skipNextSave,
  notify,
}: UseSyncActionsParams) {
  const [syncing, setSyncing] = useState(false);
  const [syncingSchedule, setSyncingSchedule] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [findingBackupsKey, setFindingBackupsKey] = useState<string | null>(null);
  const busyRef = useRef(false);
  const syncingRef = useRef(false);
  const syncingOneRef = useRef(false);
  const syncingScheduleRef = useRef(false);
  const findingBackupsRef = useRef<string | null>(null);

  /* ── Sync All (with Local Engine enrichment & dead-link auto-prune feedback) ── */
  const handleSyncAll = useCallback(async (): Promise<boolean> => {
    if (busyRef.current || syncingRef.current || syncingOneRef.current) {
      notify('กำลังซิงค์ข้อมูลอยู่ กรุณารอสักครู่', 'info');
      return false;
    }
    busyRef.current = true;
    syncingRef.current = true;
    setIsBusy(true);
    setSyncing(true);
    try {
      await flushStoreNow();
      const baseBeforeSync = storeRef.current;
      const data = await syncAllSources();
      const { channels: reconciledChannels, hadLocalEdits } = reconcileServerChannelsWithLocalEdits(
        data.channels,
        baseBeforeSync.channels,
        storeRef.current.channels,
        baseBeforeSync.hiddenChannels,
        storeRef.current.hiddenChannels
      );
      const syncHadLocalMutations = hadLocalEdits || storeRef.current !== baseBeforeSync || hasPendingSave();
      if (!syncHadLocalMutations) skipNextSave();
      dispatch({ type: 'SET_CHANNELS', channels: reconciledChannels });
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      if (Array.isArray(data.sources)) {
        dispatch({ type: 'SET_SOURCES', sources: data.sources });
      } else {
        const baseBeforeFallback = storeRef.current;
        const storeRes = await fetchStore();
        if (Array.isArray(storeRes.sources)) {
          if (storeRef.current === baseBeforeFallback && !syncHadLocalMutations && !hasPendingSave()) {
            skipNextSave();
          }
          dispatch({ type: 'SET_SOURCES', sources: storeRes.sources });
        }
      }
      const localResults = Array.isArray(data.localConfigResults) ? data.localConfigResults : [];
      const storeOkCount = data.results.filter(r => r.status === 'ok').length;
      const localOkCount = localResults.filter(r => r.status === 'ok').length;
      const totalAttempted = data.results.length + localResults.length;
      const totalOk = storeOkCount + localOkCount;

      if (totalOk === 0 && totalAttempted > 0) {
        notify(`ซิงค์แหล่งข้อมูลไม่สำเร็จ (0/${totalAttempted} แหล่งข้อมูลล้มเหลว)`, 'error');
      } else {
        const extras: string[] = [];
        if (typeof data.localConfigCount === 'number' && data.localConfigCount > 0) {
          extras.push(`+${data.localConfigCount} จากแหล่งส่วนตัว`);
        }
        if (typeof data.localEngineCount === 'number' && data.localEngineCount > 0) {
          extras.push(`+${data.localEngineCount} จาก Engine`);
        }
        if (typeof data.prunedStreams === 'number' && data.prunedStreams > 0) {
          extras.push(`ล้างลิงก์ตาย ${data.prunedStreams}`);
        }
        const suffix = extras.length > 0 ? ` · ${extras.join(' · ')}` : '';
        notify(`ซิงค์เสร็จสิ้น (${totalOk}/${totalAttempted} แหล่งข้อมูล${suffix})`, 'info');
      }

      // Also refresh live sports schedule silently against the newly synced channel library
      if (!syncingScheduleRef.current) {
        syncingScheduleRef.current = true;
        setSyncingSchedule(true);
        try {
          const baseBeforeSched = storeRef.current;
          const schedData = await syncSchedule();
          if (Array.isArray(schedData.events)) {
            // Never cancel a pending auto-save triggered by concurrent local edits during syncAll
            if (storeRef.current === baseBeforeSched && !syncHadLocalMutations && !hasPendingSave()) {
              skipNextSave();
            }
            dispatch({
              type: 'SET_SCHEDULE',
              schedule: schedData.events,
              lastScheduleSyncAt: schedData.lastScheduleSyncAt,
            });
          }
        } catch {
          // Keep source sync outcome intact even if schedule APIs are temporarily unreachable
        } finally {
          syncingScheduleRef.current = false;
          setSyncingSchedule(false);
        }
      }
      return true;
    } catch {
      notify('ซิงค์แหล่งข้อมูลไม่สำเร็จ กรุณาลองใหม่', 'error');
      return false;
    } finally {
      busyRef.current = false;
      syncingRef.current = false;
      setIsBusy(false);
      setSyncing(false);
    }
  }, [dispatch, flushStoreNow, hasPendingSave, notify, skipNextSave, storeRef]);

  /* ── Per-Channel On-Demand "Find More Backups" ── */
  const handleFindMoreBackups = useCallback(
    async (channelKey: string) => {
      if (busyRef.current || findingBackupsRef.current) {
        notify(
          findingBackupsRef.current
            ? 'กำลังค้นหาลิงก์สำรองของช่องอื่นอยู่ กรุณารอสักครู่'
            : 'กำลังซิงค์ข้อมูลอยู่ กรุณารอสักครู่',
          'info'
        );
        return;
      }
      busyRef.current = true;
      findingBackupsRef.current = channelKey;
      setIsBusy(true);
      setFindingBackupsKey(channelKey);
      const channelName =
        Object.prototype.hasOwnProperty.call(storeRef.current.channels, channelKey)
          ? storeRef.current.channels[channelKey]?.canonicalName || channelKey
          : channelKey;
      notify(`กำลังค้นหาลิงก์สำรองเพิ่มเติมสำหรับ ${channelName}...`, 'info');
      try {
        await flushStoreNow();
        const baseBeforeBackups = storeRef.current;
        const data = await findChannelBackups(channelKey);
        if (data?.channels) {
          const { channels: reconciledChannels, hadLocalEdits } = reconcileServerChannelsWithLocalEdits(
            data.channels,
            baseBeforeBackups.channels,
            storeRef.current.channels,
            baseBeforeBackups.hiddenChannels,
            storeRef.current.hiddenChannels
          );
          if (storeRef.current === baseBeforeBackups && !hadLocalEdits && !hasPendingSave()) skipNextSave();
          dispatch({ type: 'SET_CHANNELS', channels: reconciledChannels });
        }
        if (data.added > 0) {
          notify(
            `พบลิงก์สำรองเพิ่ม +${data.added} ลิงก์สำหรับ ${channelName} (รวม ${data.totalIds} ลิงก์)`,
            'info'
          );
        } else {
          notify(`ยังไม่พบลิงก์สำรองใหม่เพิ่มเติมสำหรับ ${channelName}`, 'info');
        }
      } catch {
        notify(`ค้นหาลิงก์สำรองให้ ${channelName} ไม่สำเร็จ`, 'error');
      } finally {
        busyRef.current = false;
        setIsBusy(false);
        if (findingBackupsRef.current === channelKey) {
          findingBackupsRef.current = null;
        }
        setFindingBackupsKey(prev => (prev === channelKey ? null : prev));
      }
    },
    [dispatch, flushStoreNow, hasPendingSave, notify, skipNextSave, storeRef]
  );

  /* ── Sync Live Sports Schedule ── */
  const handleSyncSchedule = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (busyRef.current || syncingScheduleRef.current) {
        if (!silent) notify('กำลังอัปเดตตารางแข่งอยู่ กรุณารอสักครู่', 'info');
        return;
      }
      busyRef.current = true;
      syncingScheduleRef.current = true;
      setIsBusy(true);
      setSyncingSchedule(true);
      try {
        await flushStoreNow();
        const baseBeforeSync = storeRef.current;
        const data = await syncSchedule();
        if (!Array.isArray(data.events)) {
          if (!silent) notify('รูปแบบข้อมูลตารางแข่งไม่ถูกต้อง', 'error');
          return;
        }
        if (storeRef.current === baseBeforeSync && !hasPendingSave()) skipNextSave();
        dispatch({
          type: 'SET_SCHEDULE',
          schedule: data.events,
          lastScheduleSyncAt: data.lastScheduleSyncAt,
        });
        if (!silent) {
          const feedResults = Array.isArray(data.feedResults) ? data.feedResults : [];
          const failedFeeds = feedResults.filter(f => f.status !== 'ok');
          if (feedResults.length > 0 && failedFeeds.length === feedResults.length) {
            notify('ดึงตารางแข่งไม่สำเร็จ (ทุกฟีดไม่ตอบสนอง)', 'error');
          } else if (failedFeeds.length > 0) {
            notify(
              `อัปเดตตารางแข่งแล้ว (${data.events.length} รายการ · ${failedFeeds.length} ลีกไม่ตอบสนอง)`,
              'info'
            );
          } else {
            notify(`อัปเดตตารางแข่งแล้ว (${data.events.length} รายการ)`, 'info');
          }
        }
      } catch {
        if (!silent) notify('ดึงตารางแข่งไม่สำเร็จ กรุณาลองใหม่', 'error');
      } finally {
        busyRef.current = false;
        syncingScheduleRef.current = false;
        setIsBusy(false);
        setSyncingSchedule(false);
      }
    },
    [dispatch, flushStoreNow, hasPendingSave, notify, skipNextSave, storeRef]
  );

  /* ── Purge Junk Channels from Store ── */
  const handlePurgeJunk = useCallback(async () => {
    if (busyRef.current) return null;
    busyRef.current = true;
    setIsBusy(true);
    try {
      await flushStoreNow();
      const baseBeforePurge = storeRef.current;
      const data = await curateStore(true);
      if (data.channels) {
        const { channels: reconciledChannels, hadLocalEdits } = reconcileServerChannelsWithLocalEdits(
          data.channels,
          baseBeforePurge.channels,
          storeRef.current.channels,
          baseBeforePurge.hiddenChannels,
          storeRef.current.hiddenChannels
        );
        if (storeRef.current === baseBeforePurge && !hadLocalEdits && !hasPendingSave()) skipNextSave();
        dispatch({ type: 'SET_CHANNELS', channels: reconciledChannels });
      }
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      return {
        purged: data.stats?.purged ?? 0,
        remaining: Object.keys(data.channels || {}).length,
      };
    } catch {
      notify('ล้างช่องขยะไม่สำเร็จ', 'error');
      return null;
    } finally {
      busyRef.current = false;
      setIsBusy(false);
    }
  }, [dispatch, flushStoreNow, hasPendingSave, notify, skipNextSave, storeRef]);

  /* ── Sync One ── */
  const handleSyncOne = useCallback(
    async (sourceId: string) => {
      if (busyRef.current || syncingRef.current || syncingOneRef.current) {
        notify('กำลังซิงค์ข้อมูลอยู่ กรุณารอสักครู่', 'info');
        return;
      }
      busyRef.current = true;
      syncingOneRef.current = true;
      setIsBusy(true);
      try {
        await flushStoreNow();
        const baseBeforeSync = storeRef.current;
        const data = await syncSingleSource(sourceId);
        if (data.channels) {
          const { channels: reconciledChannels, hadLocalEdits } = reconcileServerChannelsWithLocalEdits(
            data.channels,
            baseBeforeSync.channels,
            storeRef.current.channels,
            baseBeforeSync.hiddenChannels,
            storeRef.current.hiddenChannels
          );
          if (storeRef.current === baseBeforeSync && !hadLocalEdits && !hasPendingSave()) skipNextSave();
          dispatch({ type: 'SET_CHANNELS', channels: reconciledChannels });
        } else if (storeRef.current === baseBeforeSync && !hasPendingSave()) {
          skipNextSave();
        }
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
      } finally {
        busyRef.current = false;
        syncingOneRef.current = false;
        setIsBusy(false);
      }
    },
    [dispatch, flushStoreNow, hasPendingSave, notify, skipNextSave, storeRef]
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
    isBusy,
    findingBackupsKey,
    handleSyncAll,
    handleSyncOne,
    handleFindMoreBackups,
    handleSyncSchedule,
    handlePurgeJunk,
    handleRestorePresets,
  };
}
