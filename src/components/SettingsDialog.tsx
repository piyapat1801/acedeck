/* ── SettingsDialog — Draft-State System Settings & Safe Demo Loader (shadcn/ui) ── */

import React, { useState, useEffect } from 'react';
import { RotateCcw } from 'lucide-react';
import type { EngineStatus, Settings } from '@/types';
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
import { isAllowedEngineHost } from '../../shared/validation.mjs';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: Settings;
  engine: EngineStatus;
  hiddenChannels?: Record<string, string>;
  onUnhideChannel?: (channelKey: string) => void;
  onUnhideAllChannels?: () => void;
  onSave: (settings: Settings) => Promise<boolean> | boolean | void;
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
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDemo, setConfirmDemo] = useState(false);

  // Sync draft whenever dialog opens so Escape/Cancel cleanly discards unsaved edits
  useEffect(() => {
    if (open) {
      setHost(settings.engineHost);
      setPort(String(settings.enginePort));
      setProbeDuration(settings.probeDurationSec);
      setAutoPromote(settings.autoPromote);
      setError('');
      setSaving(false);
      setConfirmDemo(false);
    }
  }, [open, settings]);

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
    try {
      const ok = await onSave({
        engineHost: trimmedHost,
        enginePort: parsedPort,
        probeDurationSec: probeDuration,
        autoPromote,
      });
      if (ok !== false) {
        onOpenChange(false);
      } else {
        setError('ไม่สามารถบันทึกการตั้งค่าลงเซิร์ฟเวอร์ได้ กรุณาตรวจสอบค่าที่ระบุ');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>ตั้งค่าระบบ</DialogTitle>
          <DialogDescription>
            กำหนดการเชื่อมต่อ Ace Stream Engine และพฤติกรรมการทดสอบสตรีม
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
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>
              ยกเลิก
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'กำลังบันทึก…' : 'บันทึกการตั้งค่า'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
