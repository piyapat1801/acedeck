/* ── SettingsDialog — System Settings, Preferred Player, Engine Buffer Helper & Safe Demo Loader ── */

import React, { useState, useEffect } from 'react';
import { Gauge, Loader2, RotateCcw } from 'lucide-react';
import type { EngineStatus, PreferredPlayer, Settings } from '@/types';
import { applyEngineSettings, fetchEngineSettings } from '@/api/acedeckApi';
import type { EngineSettingsInfo } from '@/api/acedeckApi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { AceDeckPlayer, isNativeAndroid } from '@/native/platform';
import type { InstalledPlayersInfo } from '@/native/platform';
import { isAllowedEngineHost } from '../../shared/validation.mjs';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: Settings;
  engine: EngineStatus;
  hiddenChannels?: Record<string, string>;
  onUnhideChannel?: (channelKey: string) => void;
  onUnhideAllChannels?: () => void;
  onSave: (settings: Settings) => Promise<boolean | void> | boolean | void;
  onLoadDemo: () => void;
}

export const SettingsDialog: React.FC<SettingsDialogProps> = ({
  open,
  onOpenChange,
  settings,
  engine,
  hiddenChannels,
  onUnhideChannel,
  onUnhideAllChannels,
  onSave,
  onLoadDemo,
}) => {
  const hiddenEntries = Object.entries(hiddenChannels || {});
  const [host, setHost] = useState(settings.engineHost);
  const [port, setPort] = useState(String(settings.enginePort));
  const [probeDuration, setProbeDuration] = useState(settings.probeDurationSec);
  const [autoPromote, setAutoPromote] = useState(settings.autoPromote);
  const [preferredPlayer, setPreferredPlayer] = useState<PreferredPlayer>(
    settings.preferredPlayer || 'auto'
  );
  const [vlcCachingMs, setVlcCachingMs] = useState(settings.vlcNetworkCachingMs ?? 5000);
  const [autoSyncHours, setAutoSyncHours] = useState(settings.autoSyncIntervalHours ?? 3);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDemo, setConfirmDemo] = useState(false);

  const [engineInfo, setEngineInfo] = useState<EngineSettingsInfo | null>(null);
  const [loadingEngineInfo, setLoadingEngineInfo] = useState(false);
  const [applyingBuffer, setApplyingBuffer] = useState(false);
  const [bufferStatusMsg, setBufferStatusMsg] = useState<string | null>(null);
  const [bufferStatusTone, setBufferStatusTone] = useState<'success' | 'error'>('success');
  const [installedPlayers, setInstalledPlayers] = useState<InstalledPlayersInfo | null>(null);
  const nativeAndroid = isNativeAndroid();

  // Sync draft whenever dialog opens so Escape/Cancel cleanly discards unsaved edits
  useEffect(() => {
    if (open) {
      setHost(settings.engineHost);
      setPort(String(settings.enginePort));
      setProbeDuration(settings.probeDurationSec);
      setAutoPromote(settings.autoPromote);
      setPreferredPlayer(settings.preferredPlayer || 'auto');
      setVlcCachingMs(settings.vlcNetworkCachingMs ?? 5000);
      setAutoSyncHours(settings.autoSyncIntervalHours ?? 3);
      setError('');
      setSaving(false);
      setConfirmDemo(false);
      setBufferStatusMsg(null);
      setBufferStatusTone('success');
    }
  }, [open, settings]);

  // Query Engine tuning capability when dialog opens
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadingEngineInfo(true);
    fetchEngineSettings()
      .then(info => {
        if (active) setEngineInfo(info);
      })
      .catch(() => {
        if (active) setEngineInfo(null);
      })
      .finally(() => {
        if (active) setLoadingEngineInfo(false);
      });
    return () => {
      active = false;
    };
  }, [open, engine.online]);

  useEffect(() => {
    if (!open || !nativeAndroid) return;
    let active = true;
    AceDeckPlayer.checkInstalledPlayers()
      .then(info => {
        if (active) setInstalledPlayers(info);
      })
      .catch(() => {
        if (active) setInstalledPlayers(null);
      });
    return () => {
      active = false;
    };
  }, [open, nativeAndroid]);

  const handleApplyRecommendedBuffer = async () => {
    setApplyingBuffer(true);
    setBufferStatusMsg(null);
    try {
      const res = await applyEngineSettings({ liveBufferSec: 25, vodBufferSec: 15 });
      if (res.ok) {
        setBufferStatusTone('success');
        setBufferStatusMsg('ตั้งค่า Live Buffer 25 วินาทีบน Engine สำเร็จแล้ว');
      } else {
        setBufferStatusTone('error');
        setBufferStatusMsg(
          res.error || 'เวอร์ชัน Engine นี้ต้องตั้งค่า Live Buffer ด้วยตนเองใน System Tray'
        );
      }
    } catch {
      setBufferStatusTone('error');
      setBufferStatusMsg('ไม่สามารถส่งคำสั่งตั้งค่าไปยัง Engine ได้');
    } finally {
      setApplyingBuffer(false);
    }
  };
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmedHost = host.trim();
    if (!trimmedHost || !isAllowedEngineHost(trimmedHost)) {
      setError('กรุณาระบุ Host ที่ถูกต้อง (รองรับ localhost, 127.0.0.1, ::1 หรือ IP ภายใน 10.x / 172.16–31.x / 192.168.x)');
      return;
    }
    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setError('กรุณาระบุ Port ระหว่าง 1 ถึง 65535');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const ok = await onSave({
        engineHost: trimmedHost,
        enginePort: parsedPort,
        probeDurationSec: probeDuration,
        autoPromote,
        preferredPlayer,
        vlcNetworkCachingMs: vlcCachingMs,
        autoSyncIntervalHours: autoSyncHours,
      });
      if (ok !== false) {
        onOpenChange(false);
      } else {
        setError('ไม่สามารถบันทึกการตั้งค่าลงเซิร์ฟเวอร์ได้ กรุณาตรวจสอบค่าที่ระบุ');
      }
    } catch {
      setError('ไม่สามารถบันทึกการตั้งค่าลงเซิร์ฟเวอร์ได้ กรุณาลองใหม่');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={next => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-md" onOpenAutoFocus={e => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>ตั้งค่าระบบ</DialogTitle>
          <DialogDescription>
            กำหนดการเชื่อมต่อ Ace Stream Engine, ตัวเล่นหลัก, ความสดแหล่งข้อมูล และการทดสอบสตรีม
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="space-y-5 overflow-y-auto px-5 py-4">
            {/* Engine Connection */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-foreground">
                  การเชื่อมต่อ Ace Stream Engine
                </span>
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 text-xs font-medium',
                    engine.online ? 'text-emerald-400' : 'text-red-400'
                  )}
                >
                  <span
                    className={cn(
                      'h-2 w-2 rounded-full',
                      engine.online ? 'bg-emerald-400' : 'bg-red-400'
                    )}
                  />
                  {engine.online
                    ? `ออนไลน์${engine.version ? ` v${engine.version}` : ''}`
                    : 'ออฟไลน์'}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="settings-host">Host</Label>
                  <Input
                    id="settings-host"
                    className="font-mono text-xs"
                    value={host}
                    onChange={e => {
                      setHost(e.target.value);
                      if (error) setError('');
                    }}
                    placeholder="127.0.0.1"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="settings-port">Port</Label>
                  <Input
                    id="settings-port"
                    type="number"
                    min={1}
                    max={65535}
                    className="font-mono text-xs"
                    value={port}
                    onChange={e => {
                      setPort(e.target.value);
                      if (error) setError('');
                    }}
                    placeholder="6878"
                  />
                </div>
              </div>
              {error && <p className="text-xs text-red-400">{error}</p>}
            </div>

            <Separator />

            {/* Player, VLC Buffer & Auto-Sync Freshness */}
            <div className="space-y-3.5">
              <div className="text-xs font-semibold text-foreground">
                ตัวเล่น &amp; ความลื่นไหล
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="settings-player">ตัวเล่นหลัก (Ace Stream)</Label>
                  <select
                    id="settings-player"
                    aria-label="ตัวเล่นหลักสำหรับ Ace Stream"
                    value={preferredPlayer}
                    onChange={e => setPreferredPlayer(e.target.value as PreferredPlayer)}
                    className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {nativeAndroid ? (
                      <>
                        <option value="vlc">VLC Media Player (แนะนำ — ไม่ติด Pro)</option>
                        <option value="auto">อัตโนมัติ (ใช้ VLC เป็นหลัก)</option>
                        <option value="aceplayer">Ace Stream Player (อาจติดสิทธิ์ Pro)</option>
                      </>
                    ) : (
                      <>
                        <option value="auto">อัตโนมัติ (ค่าเริ่มต้น Engine)</option>
                        <option value="aceplayer">Ace Player HD</option>
                        <option value="vlc">VLC Media Player</option>
                      </>
                    )}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="settings-vlc-cache">บัฟเฟอร์ VLC (.m3u)</Label>
                  <select
                    id="settings-vlc-cache"
                    aria-label="บัฟเฟอร์ network-caching สำหรับ VLC"
                    value={vlcCachingMs}
                    onChange={e => setVlcCachingMs(Number(e.target.value))}
                    className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value={2000}>2 วินาที (ดีเลย์ต่ำ)</option>
                    <option value={5000}>5 วินาที (แนะนำ)</option>
                    <option value={8000}>8 วินาที (กันกระตุกสูง)</option>
                    <option value={12000}>12 วินาที (เน็ตแกว่งมาก)</option>
                  </select>
                </div>
              </div>

              {nativeAndroid && (
                <div className="rounded-md border border-border bg-background/60 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
                  <div className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                    <span>แอปบนแท็บเล็ต:</span>
                    <span className={installedPlayers?.vlc ? 'text-emerald-400' : 'text-amber-400'}>
                      {installedPlayers?.vlc ? 'VLC พร้อมใช้งาน' : 'ยังไม่พบ VLC'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className={installedPlayers?.aceStream ? 'text-emerald-400' : 'text-amber-400'}>
                      {installedPlayers?.aceStream ? 'พบ Ace Stream Engine' : 'ยังไม่พบ Ace Stream'}
                    </span>
                  </div>
                  <p className="mt-1">
                    หาก Ace Stream Engine บนแท็บเล็ตติดสิทธิ์ Premium สามารถเปลี่ยน Host ด้านบนเป็น IP ของ PC ใน Wi-Fi เดียวกัน (เช่น <span className="font-mono text-foreground">192.168.1.x</span> พอร์ต <span className="font-mono text-foreground">6878</span>) เพื่อส่งสตรีมเข้า VLC บนแท็บเล็ตได้ไม่จำกัด
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="settings-autosync">ซิงค์แหล่งข้อมูลอัตโนมัติ (เปิดแอป + เป็นรอบเวลา)</Label>
                <select
                  id="settings-autosync"
                  aria-label="รอบเวลาซิงค์แหล่งข้อมูลอัตโนมัติ"
                  value={autoSyncHours}
                  onChange={e => setAutoSyncHours(Number(e.target.value))}
                  className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value={0}>ปิด (ซิงค์เฉพาะตอนกดเอง)</option>
                  <option value={0.5}>ทุก 30 นาที (เหมาะกับวันแข่ง)</option>
                  <option value={1}>ทุก 1 ชั่วโมง</option>
                  <option value={2}>ทุก 2 ชั่วโมง</option>
                  <option value={3}>ทุก 3 ชั่วโมง (แนะนำ)</option>
                  <option value={6}>ทุก 6 ชั่วโมง</option>
                  <option value={12}>ทุก 12 ชั่วโมง</option>
                </select>
              </div>

              {/* Engine Live Buffer Helper Card */}
              <div className="space-y-2 rounded-md border border-border bg-background/70 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <Gauge className="h-3.5 w-3.5 text-blue-400" />
                    จูน Ace Stream Engine ให้ดูลื่น
                  </span>
                  {loadingEngineInfo && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
                </div>

                {engineInfo?.supported ? (
                  <div className="space-y-2">
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Engine รองรับการปรับบัฟเฟอร์ผ่าน API — กดด้านล่างเพื่อตั้งค่าแนะนำสำหรับกีฬาสด (Live Buffer 25 วินาที)
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={applyingBuffer}
                      onClick={() => void handleApplyRecommendedBuffer()}
                    >
                      {applyingBuffer && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>ใช้ค่าแนะนำ (Live Buffer 25s)</span>
                    </Button>
                  </div>
                ) : (
                  <ul className="space-y-1 text-xs leading-relaxed text-muted-foreground">
                    <li>
                      • ตั้ง <span className="font-mono text-foreground">Live Buffer = 25–30s</span> (คลิกขวาไอคอน Ace Stream ที่มุมขวาล่าง → Options)
                    </li>
                    <li>
                      • จำกัด <span className="font-mono text-foreground">Upload Limit ~80%</span> ของเน็ตอัปโหลด กันท่อเต็มแล้วภาพกระตุก
                    </li>
                    <li>
                      • เปิด <span className="font-mono text-foreground">UPnP</span> หรือ Forward <span className="font-mono text-foreground">Port 8621</span> บนเราเตอร์เพื่อให้เชื่อม peer ได้มากขึ้น
                    </li>
                  </ul>
                )}

                {bufferStatusMsg && (
                  <p
                    className={cn(
                      'text-xs leading-relaxed',
                      bufferStatusTone === 'success' ? 'text-emerald-300' : 'text-amber-300'
                    )}
                  >
                    {bufferStatusMsg}
                  </p>
                )}
              </div>
            </div>

            <Separator />

            {/* Stream Probe Behavior */}
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="settings-duration">ระยะเวลาทดสอบต่อสตรีม</Label>
                  <span className="font-mono text-xs text-foreground">{probeDuration} วินาที</span>
                </div>
                <input
                  id="settings-duration"
                  type="range"
                  min={6}
                  max={15}
                  value={probeDuration}
                  onChange={e => setProbeDuration(parseInt(e.target.value, 10))}
                  className="w-full cursor-pointer accent-blue-600"
                />
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>6 วินาที (เร็ว)</span>
                  <span>15 วินาที (ละเอียด)</span>
                </div>
              </div>

              <div className="flex items-start justify-between gap-4">
                <div className="space-y-0.5">
                  <Label htmlFor="settings-autopromote" className="text-foreground">
                    เลื่อนลิงก์ที่ลื่นที่สุดเป็นหลักอัตโนมัติ
                  </Label>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    สลับลิงก์สำรองที่ได้คะแนนสูงกว่าขึ้นเป็นลิงก์หลัก (ยกเว้นลิงก์ที่ปักหมุดไว้)
                  </p>
                </div>
                <Switch
                  id="settings-autopromote"
                  checked={autoPromote}
                  onCheckedChange={setAutoPromote}
                />
              </div>
            </div>

            <Separator />

            {/* Hidden Channels Blocklist Recovery */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  ช่องที่ซ่อนถาวร ({hiddenEntries.length})
                </span>
                {hiddenEntries.length > 0 && onUnhideAllChannels && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onUnhideAllChannels}
                    className="h-7 px-2 text-xs"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>กู้คืนทั้งหมด</span>
                  </Button>
                )}
              </div>

              {hiddenEntries.length === 0 ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  ยังไม่มีช่องที่ซ่อน — ซ่อนช่องที่ไม่ต้องการได้จากเมนู ⋯ บนการ์ดช่องเพื่อไม่ให้กลับมาเมื่อซิงค์ใหม่
                </p>
              ) : (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    ช่องเหล่านี้จะถูกข้ามเมื่อซิงค์แหล่งข้อมูล กดกู้คืนเพื่อให้กลับมาในรอบซิงค์ถัดไป
                  </p>
                  <div className="max-h-36 divide-y divide-border overflow-y-auto rounded-md border border-border bg-background">
                    {hiddenEntries.map(([key, name]) => (
                      <div key={key} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                        <span className="min-w-0 flex-1 truncate py-0.5 text-foreground" title={name}>
                          {name}
                        </span>
                        {onUnhideChannel && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => onUnhideChannel(key)}
                            className="h-7 shrink-0 px-2 text-xs"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>กู้คืน</span>
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            <Separator />

            {/* Demo Dataset (Two-Step Confirmation) */}
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-foreground">ข้อมูลตัวอย่างสำหรับทดสอบ</div>
              {confirmDemo ? (
                <div className="space-y-2.5 rounded-md border border-amber-500/30 bg-amber-500/10 p-3">
                  <p className="text-xs leading-relaxed text-amber-200">
                    การโหลดข้อมูลตัวอย่างจะแทนที่รายชื่อช่องและตารางแข่งปัจจุบันทั้งหมด ต้องการดำเนินการต่อหรือไม่?
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={() => {
                        onLoadDemo();
                        setConfirmDemo(false);
                        onOpenChange(false);
                      }}
                    >
                      ยืนยันโหลดข้อมูลตัวอย่าง
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmDemo(false)}
                    >
                      ยกเลิก
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirmDemo(true)}
                  className="w-full"
                >
                  โหลดข้อมูลตัวอย่าง (แทนที่ข้อมูลปัจจุบัน)
                </Button>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                if (!saving) onOpenChange(false);
              }}
            >
              ยกเลิก
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>กำลังบันทึก...</span>
                </>
              ) : (
                'บันทึกการตั้งค่า'
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
