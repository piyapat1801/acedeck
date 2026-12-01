/* ── SourcesModal — Multi-Source Manager, Raw Paste & Backup/Export (shadcn/ui) ── */

import React, { useState, useMemo, useEffect } from 'react';
import {
  RefreshCw,
  Plus,
  Trash2,
  Download,
  Upload,
  Sparkles,
  Brush,
  Check,
  X,
  Database,
  AlertCircle,
} from 'lucide-react';
import type { Source, AppStore } from '@/types';
import { parseRawText } from '@/utils/parser';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

interface SourcesModalProps {
  open: boolean;
  sources: Source[];
  store: AppStore;
  syncing?: boolean;
  onClose: () => void;
  onAddSource: (source: Source) => void;
  onRemoveSource: (id: string) => void;
  onToggleSource: (id: string) => void;
  onSyncAll: () => Promise<void> | void;
  onSyncOne: (id: string) => Promise<void> | void;
  onImportPaste: (items: { cid: string; label: string }[]) => void;
  onImportStore: (store: AppStore) => void;
  onExportM3U: () => void;
  onRestorePresets: () => Promise<void> | void;
  onPurgeJunk: () => Promise<{ purged: number; remaining: number } | null>;
}

type TabKey = 'sources' | 'add' | 'paste' | 'export';

export const SourcesModal: React.FC<SourcesModalProps> = ({
  open,
  sources,
  store,
  syncing = false,
  onClose,
  onAddSource,
  onRemoveSource,
  onToggleSource,
  onSyncAll,
  onSyncOne,
  onImportPaste,
  onImportStore,
  onExportM3U,
  onRestorePresets,
  onPurgeJunk,
}) => {
  const [tab, setTab] = useState<TabKey>('sources');

  useEffect(() => {
    if (open) setTab('sources');
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={isOpen => !isOpen && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>จัดการแหล่งข้อมูล</DialogTitle>
          <DialogDescription>
            เพิ่มแหล่งลิงก์ M3U / Ace Stream ซิงค์ช่อง วาง Content ID หรือสำรองข้อมูล
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={v => setTab(v as TabKey)}
          className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 py-4"
        >
          <TabsList className="h-auto min-h-9 w-full justify-start overflow-x-auto">
            <TabsTrigger value="sources">แหล่งข้อมูล ({sources.length})</TabsTrigger>
            <TabsTrigger value="add">เพิ่มใหม่</TabsTrigger>
            <TabsTrigger value="paste">วาง ID</TabsTrigger>
            <TabsTrigger value="export">สำรองและส่งออก</TabsTrigger>
          </TabsList>

          <div className="min-h-0 flex-1 overflow-y-auto pt-1">
            <TabsContent value="sources" className="mt-3">
              <SourcesListTab
                sources={sources}
                syncing={syncing}
                onToggle={onToggleSource}
                onRemove={onRemoveSource}
                onSyncAll={onSyncAll}
                onSyncOne={onSyncOne}
                onRestorePresets={onRestorePresets}
                onPurgeJunk={onPurgeJunk}
                onGoAdd={() => setTab('add')}
              />
            </TabsContent>

            <TabsContent value="add" className="mt-3">
              <AddSourceTab
                existingUrls={sources.map(s => s.url)}
                onAdd={src => {
                  onAddSource(src);
                  setTab('sources');
                }}
              />
            </TabsContent>

            <TabsContent value="paste" className="mt-3">
              <RawPasteTab onImport={onImportPaste} />
            </TabsContent>

            <TabsContent value="export" className="mt-3">
              <BackupExportTab
                store={store}
                onImportStore={onImportStore}
                onExportM3U={onExportM3U}
              />
            </TabsContent>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
};

/* ── Tab 1: Sources List (Flat Hairline Rows — Zero Nested Cards) ── */

const TYPE_LABELS: Record<Source['type'], string> = {
  m3u: 'M3U/HLS',
  json: 'JSON',
  html: 'HTML',
  search: 'Search',
  'acestream-api': 'ACE API',
};

const SourcesListTab: React.FC<{
  sources: Source[];
  syncing: boolean;
  onToggle: (id: string) => void;
  onRemove: (id: string) => void;
  onSyncAll: () => Promise<void> | void;
  onSyncOne: (id: string) => Promise<void> | void;
  onRestorePresets: () => Promise<void> | void;
  onPurgeJunk: () => Promise<{ purged: number; remaining: number } | null>;
  onGoAdd: () => void;
}> = ({
  sources,
  syncing,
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

  const handleRestore = async () => {
    setRestoring(true);
    try {
      await onRestorePresets();
    } finally {
      setRestoring(false);
    }
  };

  const handlePurge = async () => {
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
          <Button size="sm" onClick={handleRestore} disabled={restoring}>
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
          <Button variant="outline" size="sm" onClick={handleRestore} disabled={restoring}>
            <Sparkles className="h-3.5 w-3.5" />
            <span>{restoring ? 'กำลังโหลด...' : 'กู้คืนค่าแนะนำ'}</span>
          </Button>

          {confirmPurge ? (
            <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1">
              <span className="text-xs text-red-300">ยืนยันล้างช่องขยะ?</span>
              <Button variant="destructive" size="sm" onClick={handlePurge} disabled={purging} className="h-7 px-2">
                {purging ? 'กำลังล้าง...' : 'ยืนยัน'}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmPurge(false)} className="h-7 px-2">
                ยกเลิก
              </Button>
            </div>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setConfirmPurge(true)} disabled={purging}>
              <Brush className="h-3.5 w-3.5" />
              <span>ล้างช่องขยะ</span>
            </Button>
          )}

          <Button size="sm" onClick={onSyncAll} disabled={syncing || enabledCount === 0}>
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
                      ซิงค์ล่าสุด{' '}
                      {new Date(src.lastSyncAt).toLocaleTimeString('th-TH', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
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
                  disabled={isRowSyncing || syncing}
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

/* ── Tab 2: Add Source Form ── */

const SOURCE_TYPES = ['m3u', 'html', 'acestream-api', 'json', 'search'] as const;
type SourceType = (typeof SOURCE_TYPES)[number];

const TYPE_PLACEHOLDERS: Record<SourceType, string> = {
  m3u: 'https://iptv-org.github.io/iptv/countries/th.m3u',
  json: 'https://api.example.com/channels.json',
  html: 'https://acestreamid.com/',
  search: 'https://search-ace.stream/?query=sport',
  'acestream-api': 'https://api.acestream.me/all?api_version=1.0&api_key=test_api_key',
};

const AddSourceTab: React.FC<{
  existingUrls: string[];
  onAdd: (src: Source) => void;
}> = ({ existingUrls, onAdd }) => {
  const [name, setName] = useState('');
  const [type, setType] = useState<SourceType>('m3u');
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');

  const isDuplicateUrl = useMemo(() => {
    const normalized = url.trim().toLowerCase();
    if (!normalized) return false;
    return existingUrls.some(u => u.trim().toLowerCase() === normalized);
  }, [url, existingUrls]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName) {
      setError('กรุณากรอกชื่อแหล่งข้อมูล');
      return;
    }
    if (!/^https?:\/\/\S+$/i.test(trimmedUrl)) {
      setError('URL ต้องขึ้นต้นด้วย http:// หรือ https://');
      return;
    }
    if (existingUrls.some(u => u.trim().toLowerCase() === trimmedUrl.toLowerCase())) {
      setError('URL นี้มีอยู่ในแหล่งข้อมูลแล้ว');
      return;
    }
    onAdd({
      id: `src-${Date.now()}`,
      name: trimmedName,
      type,
      url: trimmedUrl,
      enabled: true,
      lastSyncStatus: null,
      lastSyncAt: null,
      extractedCount: 0,
    });
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="src-name">ชื่อแหล่งข้อมูล *</Label>
        <Input
          id="src-name"
          placeholder="เช่น เพลย์ลิสต์กีฬาไทย"
          value={name}
          onChange={e => {
            setName(e.target.value);
            if (error) setError('');
          }}
        />
      </div>

      <div className="space-y-1.5">
        <Label>ประเภทแหล่งข้อมูล</Label>
        <div className="flex flex-wrap gap-1.5">
          {SOURCE_TYPES.map(t => (
            <Button
              key={t}
              type="button"
              size="sm"
              variant={type === t ? 'secondary' : 'outline'}
              onClick={() => setType(t)}
              className={cn(type === t && 'border-primary/40 text-foreground')}
            >
              {TYPE_LABELS[t]}
            </Button>
          ))}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {type === 'm3u' && 'รองรับทั้งลิงก์ acestream:// และลิงก์ HLS (.m3u8) อัตโนมัติ'}
          {type === 'acestream-api' && 'ดึงรายการช่องและค่า availability จาก Ace Stream JSON API'}
          {type === 'html' && 'ดึง Content ID (40 ตัวอักษรฐาน 16) จากหน้าเว็บ HTML'}
          {type === 'json' && 'ดึงข้อมูลช่องจากไฟล์หรือ API รูปแบบ JSON'}
          {type === 'search' && 'ดึงผลลัพธ์จากลิงก์ค้นหาช่อง Ace Stream'}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="src-url">URL *</Label>
        <Input
          id="src-url"
          className="font-mono text-xs"
          placeholder={TYPE_PLACEHOLDERS[type]}
          value={url}
          onChange={e => {
            setUrl(e.target.value);
            if (error) setError('');
          }}
        />
        {isDuplicateUrl && !error && (
          <p className="text-xs text-amber-400">URL นี้มีอยู่ในแหล่งข้อมูลแล้ว</p>
        )}
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}

      <div className="flex justify-end pt-1">
        <Button type="submit" disabled={!name.trim() || !url.trim() || isDuplicateUrl}>
          <Plus className="h-4 w-4" />
          <span>บันทึกแหล่งข้อมูล</span>
        </Button>
      </div>
    </form>
  );
};

/* ── Tab 3: Raw Paste Importer ── */

const RawPasteTab: React.FC<{ onImport: (items: { cid: string; label: string }[]) => void }> = ({
  onImport,
}) => {
  const [text, setText] = useState('');
  const parsed = useMemo(() => parseRawText(text), [text]);

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="raw-paste-input">วางข้อความที่มี Content ID (40 ตัวอักษรฐาน 16)</Label>
        <p className="text-xs leading-relaxed text-muted-foreground">
          ระบบจะดึงรหัส 40 หลักและจับคู่ชื่อช่องใกล้เคียงให้อัตโนมัติ
        </p>
        <textarea
          id="raw-paste-input"
          rows={6}
          value={text}
          onChange={e => setText(e.target.value)}
          placeholder={'beIN SPORTS 1 - aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44\nacestream://bb22cc33dd44ee55ff66aa11bb22cc33dd44ee55 Sky Sports F1'}
          className="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      {text.trim().length > 0 && parsed.length === 0 ? (
        <p className="text-xs leading-relaxed text-amber-400">
          ไม่พบ Content ID (40 ตัวอักษรฐาน 16) ในข้อความที่วาง
        </p>
      ) : parsed.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted-foreground">
            พบทั้งหมด {parsed.length} รายการ
          </div>
          <div className="max-h-40 divide-y divide-border overflow-y-auto rounded-md border border-border bg-background">
            {parsed.map(item => (
              <div key={item.cid} className="flex items-center justify-between gap-2 px-3 py-2 text-xs leading-normal">
                <span className="min-w-0 flex-1 truncate py-0.5 text-foreground">{item.label}</span>
                <span className="shrink-0 font-mono text-muted-foreground">
                  {item.cid.slice(0, 10)}…
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex justify-end pt-1">
        <Button onClick={() => onImport(parsed)} disabled={parsed.length === 0}>
          นำเข้า {parsed.length} รายการ
        </Button>
      </div>
    </div>
  );
};

/* ── Tab 4: Backup & Export (Flat Hairline Sections — Single Primary CTA) ── */

const BackupExportTab: React.FC<{
  store: AppStore;
  onImportStore: (store: AppStore) => void;
  onExportM3U: () => void;
}> = ({ store, onImportStore, onExportM3U }) => {
  const [importError, setImportError] = useState('');
  const [importSuccess, setImportSuccess] = useState('');
  const [pendingImport, setPendingImport] = useState<AppStore | null>(null);

  const exportJSON = () => {
    const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `acedeck-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const importJSON = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (
          data &&
          typeof data === 'object' &&
          data.settings &&
          typeof data.settings === 'object' &&
          Array.isArray(data.sources) &&
          data.channels &&
          typeof data.channels === 'object' &&
          !Array.isArray(data.channels)
        ) {
          const host = data.settings.engineHost;
          const port = data.settings.enginePort;
          const validHost = typeof host === 'string' && /^[a-zA-Z0-9.-]+$/.test(host);
          const validPort =
            typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
          if (!validHost || !validPort) {
            setPendingImport(null);
            setImportSuccess('');
            setImportError(
              'ค่าการตั้งค่า Engine ไม่ถูกต้อง — engineHost ต้องเป็นชื่อโฮสต์หรือ IP และ enginePort ต้องเป็นจำนวนเต็ม 1–65535'
            );
            return;
          }

          setPendingImport({
            ...data,
            schedule: Array.isArray(data.schedule) ? data.schedule : [],
          });
          setImportError('');
          setImportSuccess('');
        } else {
          setPendingImport(null);
          setImportSuccess('');
          setImportError('รูปแบบไฟล์ไม่ถูกต้อง — ต้องมี settings, sources และ channels');
        }
      } catch {
        setPendingImport(null);
        setImportSuccess('');
        setImportError('ไม่สามารถอ่านไฟล์ JSON ได้ กรุณาตรวจสอบไฟล์');
      }
    };
    input.click();
  };

  const confirmImport = () => {
    if (!pendingImport) return;
    onImportStore(pendingImport);
    setPendingImport(null);
    setImportError('');
    setImportSuccess('นำเข้าข้อมูลสำรองเรียบร้อยแล้ว');
  };

  const totalChannels = Object.keys(store.channels).length;
  const smoothCount = useMemo(
    () =>
      Object.values(store.channels).filter(ch => {
        const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
        return primary?.lastProbe?.rating === 'smooth';
      }).length,
    [store.channels]
  );

  return (
    <div className="divide-y divide-border rounded-md border border-border bg-background">
      {/* Section 1: Export Smooth M3U — Single Primary CTA */}
      <div className="space-y-3 p-4">
        <div>
          <h4 className="text-sm font-semibold leading-normal text-foreground">
            ส่งออกเพลย์ลิสต์ช่องลื่นไหล (.m3u)
          </h4>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            สร้างไฟล์เพลย์ลิสต์สำหรับเปิดใน VLC หรือ Ace Player (เฉพาะช่องที่ผ่านการทดสอบระดับลื่นไหล)
          </p>
        </div>
        <Button onClick={onExportM3U} disabled={smoothCount === 0}>
          <Download className="h-4 w-4" />
          <span>ส่งออก {smoothCount} ช่องลื่นไหล (.m3u)</span>
        </Button>
        {smoothCount === 0 && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            กดทดสอบช่องก่อนเพื่อหาช่องระดับลื่นไหลสำหรับส่งออก
          </p>
        )}
      </div>

      {/* Section 2: Full JSON Backup & Restore — Outline Secondary Actions */}
      <div className="space-y-3 p-4">
        <div>
          <h4 className="text-sm font-semibold leading-normal text-foreground">
            สำรองและกู้คืนข้อมูลทั้งหมด (JSON)
          </h4>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            ปัจจุบันมี {totalChannels} ช่อง, {store.sources.length} แหล่งข้อมูล และ {store.schedule.length} รายการแข่ง
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={exportJSON}>
            <Download className="h-3.5 w-3.5" />
            <span>ดาวน์โหลดไฟล์สำรอง (.json)</span>
          </Button>
          <Button variant="outline" size="sm" onClick={importJSON}>
            <Upload className="h-3.5 w-3.5" />
            <span>นำเข้าจากไฟล์สำรอง</span>
          </Button>
        </div>

        {pendingImport && (
          <div className="space-y-2.5 rounded-md border border-amber-500/30 bg-amber-500/10 p-3">
            <p className="text-xs leading-relaxed text-amber-200">
              พบ {Object.keys(pendingImport.channels).length} ช่อง, {pendingImport.sources.length}{' '}
              แหล่งข้อมูล, {pendingImport.schedule.length} รายการแข่ง — การนำเข้าจะแทนที่ข้อมูลปัจจุบัน
              ยืนยันหรือไม่?
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" onClick={confirmImport}>
                ยืนยันนำเข้าข้อมูล
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setPendingImport(null)}
              >
                ยกเลิก
              </Button>
            </div>
          </div>
        )}

        {importError && <p className="text-xs text-red-400">{importError}</p>}
        {importSuccess && <p className="text-xs text-emerald-400">{importSuccess}</p>}
      </div>
    </div>
  );
};
