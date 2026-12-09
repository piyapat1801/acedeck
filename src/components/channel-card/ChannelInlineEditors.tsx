/* ── Shared Inline Logo Editor, Category Editor & Permanent Hide Confirmation ── */

import React, { useState, useCallback } from 'react';
import type { CategoryKey, Channel } from '@/types';
import { CATEGORIES } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export const ASSIGNABLE_CATEGORIES = CATEGORIES.filter(
  c => c.key !== 'all' && c.key !== 'favorites'
);

export const CATEGORY_LABEL: Record<string, string> = Object.fromEntries(
  ASSIGNABLE_CATEGORIES.map(c => [c.key, c.label])
);

export type InlineEditorMode = 'none' | 'banner' | 'category' | 'hide';

export function useChannelInlineEditors({
  channelKey,
  channel,
  onUpdateBanner,
  onSetManualCategory,
  onHideChannel,
  onNotify,
}: {
  channelKey: string;
  channel: Channel;
  onUpdateBanner?: (channelKey: string, bannerUrl: string | undefined) => void;
  onSetManualCategory?: (channelKey: string, category: CategoryKey | null) => void;
  onHideChannel?: (channelKey: string) => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
}) {
  const [mode, setMode] = useState<InlineEditorMode>('none');
  const [bannerDraft, setBannerDraft] = useState(channel.bannerUrl || channel.logoUrl || '');
  const [bannerError, setBannerError] = useState('');
  const [categoryDraft, setCategoryDraft] = useState<string>(channel.manualCategory || '');

  const closeEditor = useCallback(() => {
    setMode('none');
    setBannerError('');
  }, []);

  const openLogoEditor = useCallback(() => {
    setBannerDraft(channel.bannerUrl || channel.logoUrl || '');
    setBannerError('');
    setMode('banner');
  }, [channel.bannerUrl, channel.logoUrl]);

  const openCategoryEditor = useCallback(() => {
    setCategoryDraft(channel.manualCategory || '');
    setMode('category');
  }, [channel.manualCategory]);

  const requestHide = useCallback(() => {
    setMode('hide');
  }, []);

  const saveBanner = useCallback(() => {
    const trimmed = bannerDraft.trim();
    if (trimmed && !/^https?:\/\/\S+$/i.test(trimmed)) {
      setBannerError('กรุณากรอก URL ที่ขึ้นต้นด้วย http:// หรือ https://');
      return;
    }
    onUpdateBanner?.(channelKey, trimmed || undefined);
    setBannerError('');
    setMode('none');
    onNotify?.(trimmed ? 'อัปเดตโลโก้ช่องแล้ว' : 'ลบโลโก้ช่องแล้ว', 'info');
  }, [bannerDraft, channelKey, onNotify, onUpdateBanner]);

  const clearBanner = useCallback(() => {
    setBannerDraft('');
    setBannerError('');
    onUpdateBanner?.(channelKey, undefined);
    setMode('none');
    onNotify?.('ลบโลโก้ช่องแล้ว', 'info');
  }, [channelKey, onNotify, onUpdateBanner]);

  const saveCategory = useCallback(() => {
    const nextCat = categoryDraft ? (categoryDraft as CategoryKey) : null;
    onSetManualCategory?.(channelKey, nextCat);
    setMode('none');
  }, [categoryDraft, channelKey, onSetManualCategory]);

  const confirmHide = useCallback(() => {
    setMode('none');
    onHideChannel?.(channelKey);
  }, [channelKey, onHideChannel]);

  return {
    mode,
    bannerDraft,
    setBannerDraft: (v: string) => {
      setBannerDraft(v);
      if (bannerError) setBannerError('');
    },
    bannerError,
    categoryDraft,
    setCategoryDraft,
    closeEditor,
    openLogoEditor,
    openCategoryEditor,
    requestHide,
    saveBanner,
    clearBanner,
    saveCategory,
    confirmHide,
  };
}

interface ChannelInlineEditorsProps {
  channel: Channel;
  compact?: boolean;
  state: ReturnType<typeof useChannelInlineEditors>;
}

export const ChannelInlineEditors: React.FC<ChannelInlineEditorsProps> = ({
  channel,
  compact = false,
  state,
}) => {
  if (state.mode === 'banner') {
    return (
      <div
        className={`space-y-2 border-t border-border bg-background/60 px-4 ${compact ? 'py-2.5' : 'py-3'}`}
        onKeyDown={e => {
          if (e.key === 'Escape') state.closeEditor();
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="h-8 min-w-[160px] flex-1 text-xs"
            aria-label="URL โลโก้ช่อง"
            placeholder="วาง URL โลโก้ (https://...)"
            value={state.bannerDraft}
            onChange={e => state.setBannerDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') state.saveBanner();
              if (e.key === 'Escape') state.closeEditor();
            }}
            autoFocus
          />
          <Button size="sm" onClick={state.saveBanner}>
            บันทึก
          </Button>
          {channel.bannerUrl && (
            <Button size="sm" variant="destructive" onClick={state.clearBanner}>
              ลบ
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={state.closeEditor}>
            ยกเลิก
          </Button>
        </div>
        {state.bannerError && <p className="text-xs text-red-400">{state.bannerError}</p>}
      </div>
    );
  }

  if (state.mode === 'category') {
    return (
      <div
        className={`space-y-2 border-t border-border bg-background/60 px-4 ${compact ? 'py-2.5' : 'py-3'}`}
        onKeyDown={e => {
          if (e.key === 'Escape') state.closeEditor();
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="เลือกหมวดหมู่ช่อง"
            value={state.categoryDraft}
            onChange={e => state.setCategoryDraft(e.target.value)}
            className="h-8 min-w-[150px] flex-1 rounded-md border border-input bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            autoFocus
          >
            <option value="">อัตโนมัติ ({CATEGORY_LABEL[channel.category] || channel.category})</option>
            {ASSIGNABLE_CATEGORIES.map(cat => (
              <option key={cat.key} value={cat.key}>
                {cat.label}
              </option>
            ))}
          </select>
          <Button size="sm" onClick={state.saveCategory}>
            บันทึก
          </Button>
          <Button size="sm" variant="ghost" onClick={state.closeEditor}>
            ยกเลิก
          </Button>
        </div>
      </div>
    );
  }

  if (state.mode === 'hide') {
    return (
      <div
        className={
          compact
            ? 'flex flex-wrap items-center justify-between gap-2 border-t border-red-500/25 bg-red-500/10 px-4 py-2.5'
            : 'space-y-2 border-t border-red-500/25 bg-red-500/10 px-4 py-3'
        }
        onKeyDown={e => {
          if (e.key === 'Escape') state.closeEditor();
        }}
      >
        <p className="text-xs leading-relaxed text-red-200">
          {compact
            ? `ซ่อนช่อง "${channel.canonicalName}" ถาวร? (กู้คืนได้ในตั้งค่า)`
            : `ซ่อนช่อง "${channel.canonicalName}" ถาวร? ช่องนี้จะไม่กลับมาเมื่อซิงค์ใหม่ (กู้คืนได้ในหน้าตั้งค่า)`}
        </p>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={state.closeEditor} autoFocus>
            ยกเลิก
          </Button>
          <Button size="sm" variant="destructive" onClick={state.confirmHide}>
            ยืนยันซ่อนช่อง
          </Button>
        </div>
      </div>
    );
  }

  return null;
};
