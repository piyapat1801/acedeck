/* ── PasteMatchlistDialog (Bulk Paste Schedule Importer) ── */

import React, { useState, useMemo, useEffect } from 'react';
import type { ScheduleEvent } from '@/types';
import { parseMatchlistText } from '@/utils/parser';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { formatTimeICT } from './timeFormat';

export interface PasteMatchlistDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImport: (events: ScheduleEvent[]) => void;
}

export const PasteMatchlistDialog: React.FC<PasteMatchlistDialogProps> = ({
  open,
  onOpenChange,
  onImport,
}) => {
  const [text, setText] = useState('');

  useEffect(() => {
    if (open) setText('');
  }, [open]);

  const parsed = useMemo(() => parseMatchlistText(text), [text]);

  const doImport = () => {
    if (parsed.length === 0) return;
    const events: ScheduleEvent[] = parsed.map((p, i) => ({
      ...p,
      id: `paste-${Date.now()}-${i}`,
      origin: 'manual',
    }));
    onImport(events);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>วางตารางแข่งหลายรายการ</DialogTitle>
          <DialogDescription>
            วาง 1 รายการต่อบรรทัด เช่น &quot;21:00 Arsenal vs Chelsea - Premier League&quot; หรือ &quot;9:00 PM F1 Grand Prix&quot;
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 overflow-y-auto px-5 py-4">
          <div className="space-y-1.5">
            <Label htmlFor="paste-matchlist">ข้อความตารางแข่ง</Label>
            <textarea
              id="paste-matchlist"
              rows={6}
              value={text}
              onChange={e => setText(e.target.value)}
              placeholder={'21:00 Arsenal vs Chelsea - Premier League\n23:00 F1 Grand Prix — Formula 1\n2026-12-02 02:45 Real Madrid vs Barcelona - La Liga'}
              className="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          {text.trim().length > 0 && parsed.length === 0 ? (
            <p className="text-xs leading-relaxed text-amber-400">
              ไม่พบรายการที่อ่านได้ กรุณาตรวจสอบรูปแบบเวลา (เช่น 21:00 ชื่อคู่แข่ง)
            </p>
          ) : parsed.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted-foreground">
                ตัวอย่างรายการที่พบ ({parsed.length} รายการ)
              </div>
              <div className="max-h-40 divide-y divide-border overflow-y-auto rounded-md border border-border bg-background">
                {parsed.map((ev, idx) => (
                  <div key={idx} className="flex items-center gap-2.5 px-3 py-2 text-xs leading-normal">
                    <span className="shrink-0 font-mono text-muted-foreground">
                      {formatTimeICT(ev.startTime)}
                    </span>
                    <span className="min-w-0 flex-1 truncate py-0.5 text-foreground">{ev.title}</span>
                    {ev.competition && (
                      <span
                        className="max-w-[120px] shrink-0 truncate py-0.5 text-muted-foreground"
                        title={ev.competition}
                      >
                        {ev.competition}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            ยกเลิก
          </Button>
          <Button type="button" onClick={doImport} disabled={parsed.length === 0}>
            นำเข้า {parsed.length} รายการ
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
