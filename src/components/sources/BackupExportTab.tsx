/* ── Tab 4: Backup & Export (Flat Hairline Sections — Single Primary CTA) ── */

import React, { useState, useMemo } from 'react';
import { Download, Upload } from 'lucide-react';
import type { AppStore } from '@/types';
import type { NotifyFn } from '@/hooks/useToast';
import { Button } from '@/components/ui/button';
import { isNativeAndroid } from '@/native/platform';
import { saveTextExport } from '@/native/saveFile';

const HTTP_URL_RE = /^https?:\/\/\S+$/i;

export interface BackupExportTabProps {
  store: AppStore;
  onImportStore: (store: AppStore) => void;
  onExportM3U: () => void;
  onNotify?: NotifyFn;
}

export const BackupExportTab: React.FC<BackupExportTabProps> = ({
  store,
  onImportStore,
  onExportM3U,
  onNotify,
}) => {
  const [importError, setImportError] = useState('');
  const [importSuccess, setImportSuccess] = useState('');
  const [pendingImport, setPendingImport] = useState<AppStore | null>(null);

  const exportJSON = async () => {
    const filename = `acedeck-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const res = await saveTextExport(filename, JSON.stringify(store, null, 2), 'application/json');
    if (isNativeAndroid()) {
      if (res.ok) {
        onNotify?.(
          res.location === 'Share'
            ? 'เปิดหน้าต่างแชร์ไฟล์สำรอง (.json) แล้ว'
            : 'บันทึกไฟล์สำรอง (.json) ลงโฟลเดอร์ Download แล้ว',
          'info'
        );
      } else {
        onNotify?.(res.error || 'ไม่สามารถบันทึกไฟล์สำรองได้', 'error');
      }
      return;
    }
    onNotify?.('ดาวน์โหลดไฟล์สำรอง (.json) แล้ว', 'info');
  };

  const importJSON = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.display = 'none';
    input.addEventListener('cancel', () => input.remove(), { once: true });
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

          const hasInvalidSource = data.sources.some(
            (s: unknown) =>
              !s ||
              typeof s !== 'object' ||
              typeof (s as { url?: unknown }).url !== 'string' ||
              !HTTP_URL_RE.test((s as { url: string }).url.trim())
          );
          if (hasInvalidSource) {
            setPendingImport(null);
            setImportSuccess('');
            setImportError(
              'ข้อมูลแหล่งข้อมูลไม่ถูกต้อง — URL ทุกแหล่งต้องขึ้นต้นด้วย http:// หรือ https://'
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
      } finally {
        input.remove();
      }
    };
    document.body.appendChild(input);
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
