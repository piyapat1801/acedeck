/* ── Tab 3: Raw Paste Importer ── */

import React, { useState, useMemo } from 'react';
import { parseRawText } from '@/utils/parser';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';

export interface RawPasteTabProps {
  onImport: (items: { cid: string; label: string }[]) => void;
}

export const RawPasteTab: React.FC<RawPasteTabProps> = ({ onImport }) => {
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
