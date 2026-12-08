/* ── Tab 1: Sources List (Flat Hairline Rows — Zero Nested Cards) ── */

import React, { useState } from 'react';
import {
  RefreshCw,
  Plus,
  Trash2,
  Sparkles,
  Brush,
  Check,
  X,
  Database,
  AlertCircle,
} from 'lucide-react';
import type { Source } from '@/types';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { formatTimeICT } from '@/components/schedule/timeFormat';
import { TYPE_LABELS } from './constants';

export interface SourcesListTabProps {
  sources: Source[];
  syncing: boolean;
  isBusy?: boolean;
  onToggle: (id: string) => void;
  onRemove: (id: string) => void;
  onSyncAll: () => Promise<void> | void;
  onSyncOne: (id: string) => Promise<void> | void;
  onRestorePresets: () => Promise<void> | void;
  onPurgeJunk: () => Promise<{ purged: number; remaining: number } | null>;
  onGoAdd: () => void;
}

export const SourcesListTab: React.FC<SourcesListTabProps> = ({
  sources,
  syncing,
  isBusy: externalBusy = false,
  onToggle,
  onRemove,
  onSyncAll,
  onSyncOne,
  onRestorePresets,
  onPurgeJunk,
  onGoAdd,
}) => {
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [purging, setPurging] = useState(false);
  const [purgeMsg, setPurgeMsg] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const enabledCount = sources.filter(s => s.enabled).length;
  const isBusy = syncing || externalBusy || Boolean(syncingId) || purging || restoring;

  const handleRestore = async () => {
    if (isBusy) return;
    setRestoring(true);
    try {
      await onRestorePresets();
    } finally {
      setRestoring(false);
    }
  };

  const handlePurge = async () => {
    if (isBusy) return;
    setPurging(true);
    setPurgeMsg(null);
    try {
      const res = await onPurgeJunk();
      if (res) {
        setPurgeMsg(`ล้างช่องขยะ ${res.purged} ช่องเรียบร้อย เหลือช่องคุณภาพ ${res.remaining} ช่อง`);
      }
    } finally {
      setPurging(false);
      setConfirmPurge(false);
    }
  };

  const handleSyncSingle = async (id: string) => {
    if (isBusy) return;
    setSyncingId(id);
    try {
      await onSyncOne(id);
    } finally {
      setSyncingId(null);
    }
  };

  if (sources.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-md border border-border bg-background px-6 py-12 text-center">
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
          <Database className="h-5 w-5" />
        </div>
        <p className="text-sm font-medium leading-normal text-foreground">ยังไม่มีแหล่งข้อมูล</p>
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
          กู้คืนรายการแหล่งข้อมูลแนะนำที่ตรวจสอบแล้ว หรือเพิ่ม URL ของคุณเอง
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <Button size="sm" onClick={handleRestore} disabled={isBusy}>
            <Sparkles className={cn('h-3.5 w-3.5', restoring && 'animate-pulse')} />
            <span>{restoring ? 'กำลังโหลด...' : 'กู้คืนแหล่งข้อมูลแนะนำ'}</span>
          </Button>
          <Button variant="outline" size="sm" onClick={onGoAdd}>
            <Plus className="h-3.5 w-3.5" />
            <span>เพิ่มแหล่งข้อมูลเอง</span>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Action Toolbar (1 Primary CTA: ซิงค์ทั้งหมด) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs leading-normal text-muted-foreground">
          {sources.length} แหล่ง · เปิดใช้งาน {enabledCount}
        </span>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="sm" onClick={handleRestore} disabled={isBusy}>
            <Sparkles className="h-3.5 w-3.5" />
            <span>{restoring ? 'กำลังโหลด...' : 'กู้คืนค่าแนะนำ'}</span>
          </Button>

          {confirmPurge ? (
            <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1">
              <span className="text-xs text-red-300">ยืนยันล้างช่องขยะ?</span>
              <Button variant="destructive" size="sm" onClick={handlePurge} disabled={isBusy} className="h-7 px-2">
                {purging ? 'กำลังล้าง...' : 'ยืนยัน'}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmPurge(false)} disabled={purging} className="h-7 px-2">
                ยกเลิก
              </Button>
            </div>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setConfirmPurge(true)} disabled={isBusy}>
              <Brush className="h-3.5 w-3.5" />
              <span>ล้างช่องขยะ</span>
            </Button>
          )}

          <Button size="sm" onClick={onSyncAll} disabled={isBusy || enabledCount === 0}>
            <RefreshCw className={cn('h-3.5 w-3.5', syncing && 'animate-spin')} />
            <span>{syncing ? 'กำลังซิงค์...' : 'ซิงค์ทั้งหมด'}</span>
          </Button>
        </div>
      </div>

      {purgeMsg && (
        <div className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs leading-normal text-emerald-300">
          {purgeMsg}
        </div>
      )}

      {/* Flat Hairline-Divided Source List */}
      <div className="divide-y divide-border rounded-md border border-border bg-background">
        {sources.map(src => {
          const isRowSyncing = syncingId === src.id;
          const isConfirmingDelete = confirmDeleteId === src.id;
          const statusVariant =
            src.lastSyncStatus === 'ok'
              ? 'smooth'
              : src.lastSyncStatus === 'timeout'
                ? 'unstable'
                : src.lastSyncStatus === 'error'
                  ? 'dead'
                  : null;
          const statusLabel =
            src.lastSyncStatus === 'ok'
              ? 'สำเร็จ'
              : src.lastSyncStatus === 'timeout'
                ? 'หมดเวลา'
                : src.lastSyncStatus === 'error'
                  ? 'ล้มเหลว'
                  : null;

          return (
            <div key={src.id} className="flex items-start gap-3 px-3.5 py-3">
              <div className="pt-0.5">
                <Switch
                  checked={src.enabled}
                  onCheckedChange={() => onToggle(src.id)}
                  aria-label={`เปิดหรือปิดแหล่งข้อมูล ${src.name}`}
                />
              </div>

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      'truncate py-0.5 text-sm font-medium leading-normal',
                      src.enabled ? 'text-foreground' : 'text-muted-foreground line-through'
                    )}
                  >
                    {src.name}
                  </span>
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {TYPE_LABELS[src.type] || src.type}
                  </Badge>
                  {statusVariant && statusLabel && (
                    <Badge variant={statusVariant} className="text-xs">
                      {statusLabel}
                    </Badge>
                  )}
                </div>

                <div className="truncate font-mono text-xs text-muted-foreground" title={src.url}>
                  {src.url}
                </div>

                {src.lastSyncAt && (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-normal text-muted-foreground">
                    <span>พบ {src.extractedCount} รายการ</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      ซิงค์ล่าสุด {formatTimeICT(src.lastSyncAt)}
                    </span>
                  </div>
                )}

                {src.lastSyncError && (
                  <div className="flex items-start gap-1.5 text-xs leading-normal text-red-400">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="break-all">{src.lastSyncError}</span>
                  </div>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => handleSyncSingle(src.id)}
                  disabled={isBusy}
                  aria-label={`ซิงค์ ${src.name}`}
                  title="ซิงค์แหล่งนี้"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', isRowSyncing && 'animate-spin text-primary')} />
                </Button>

                {isConfirmingDelete ? (
                  <>
                    <Button
                      variant="destructive"
                      size="icon-sm"
                      onClick={() => {
                        onRemove(src.id);
                        setConfirmDeleteId(null);
                      }}
                      aria-label="ยืนยันลบแหล่งข้อมูล"
                      title="ยืนยันลบ"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setConfirmDeleteId(null)}
                      aria-label="ยกเลิกการลบ"
                      title="ยกเลิก"
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setConfirmDeleteId(src.id)}
                    aria-label={`ลบ ${src.name}`}
                    title="ลบแหล่งข้อมูล"
                    className="text-muted-foreground hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
