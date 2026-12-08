/* ── Tab 2: Add Source Form ── */

import React, { useState, useMemo } from 'react';
import { Plus } from 'lucide-react';
import type { Source } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { isValidExternalHttpUrl } from '../../../shared/validation.mjs';
import { TYPE_LABELS } from './constants';

const SOURCE_TYPES = ['m3u', 'html', 'acestream-api', 'json', 'search'] as const;
type SourceType = (typeof SOURCE_TYPES)[number];

const TYPE_PLACEHOLDERS: Record<SourceType, string> = {
  m3u: 'https://iptv-org.github.io/iptv/countries/th.m3u',
  json: 'https://api.example.com/channels.json',
  html: 'https://acestreamid.com/',
  search: 'https://search-ace.stream/?query=sport',
  'acestream-api': 'https://api.acestream.me/all?api_version=1.0&api_key=test_api_key',
};

export interface AddSourceTabProps {
  existingUrls: string[];
  onAdd: (src: Source) => void;
}

export const AddSourceTab: React.FC<AddSourceTabProps> = ({ existingUrls, onAdd }) => {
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
    if (!isValidExternalHttpUrl(trimmedUrl)) {
      setError('URL ไม่ถูกต้องหรือไม่รองรับปลายทางนี้ (ห้ามใช้ IP เมตาดาต้าหรือที่อยู่ต้องห้าม)');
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
              aria-pressed={type === t}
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
