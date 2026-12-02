/* ── ChannelCard — Flat shadcn/ui Control Room Card (Zero AI Slop) ── */

import React, { useState, useEffect } from 'react';
import { Star, ChevronDown } from 'lucide-react';
import type { Channel, StreamID, Settings } from '@/types';
import { getChannelCuration } from '@/utils/curator';
import { isHLSStream, isInfohashStream } from '@/utils/m3u';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { PrimaryStreamBlock } from './channel-card/PrimaryStreamBlock';
import { BackupStreamRow } from './channel-card/BackupStreamRow';

interface ChannelCardProps {
  channelKey: string;
  channel: Channel;
  settings: Settings;
  engineOnline: boolean;
  testingCid: string | null;
  onToggleFavorite: (key: string) => void;
  onTestId: (
    cid: string,
    opts?: {
      streamUrl?: string;
      protocol?: string;
      streamKind?: 'content_id' | 'infohash';
      channelKey?: string;
      cidIndex?: number;
    }
  ) => void;
  onPinPrimary: (channelKey: string, cidIndex: number) => void;
  onPromote: (channelKey: string, cidIndex: number) => void;
  onUpdateBanner?: (channelKey: string, bannerUrl: string | undefined) => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onPlayHls?: (title: string, streamUrl: string) => void;
  onPlayPrimary?: (channelKey: string) => Promise<void> | void;
}

const CATEGORY_LABEL: Record<string, string> = {
  football: 'ฟุตบอล',
  bein: 'beIN SPORTS',
  combat: 'มวย / Combat',
  f1: 'F1 & มอเตอร์สปอร์ต',
  sports: 'กีฬาอื่นๆ',
  thai: 'ช่องไทย',
  movies: 'หนัง & บันเทิง',
  docs_news: 'สารคดี & ข่าว',
  international: 'ต่างประเทศ',
};

/** Unique stable key for a stream entry — HLS uses streamUrl, Ace uses cid */
function sidKey(sid: StreamID): string {
  return isHLSStream(sid) ? (sid.streamUrl ?? 'hls-unknown') : (sid.cid || 'ace-unknown');
}

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'CH';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export const ChannelCard: React.NamedExoticComponent<ChannelCardProps> = React.memo(function ChannelCard({
  channelKey,
  channel,
  settings,
  engineOnline,
  testingCid,
  onToggleFavorite,
  onTestId,
  onPinPrimary,
  onPromote,
  onUpdateBanner,
  onNotify,
  onPlayHls,
  onPlayPrimary,
}: ChannelCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [editingBanner, setEditingBanner] = useState(false);
  const [bannerDraft, setBannerDraft] = useState(channel.bannerUrl || channel.logoUrl || '');
  const [bannerError, setBannerError] = useState('');

  const activeLogoSrc = channel.bannerUrl || channel.logoUrl || '';

  useEffect(() => {
    setImgError(false);
  }, [activeLogoSrc]);

  const primary = channel.ids.find(id => id.isPrimary) || channel.ids[0];
  const backups = channel.ids.filter(id => id !== primary);
  const sourceCount = new Set(channel.ids.flatMap(id => id.sources)).size;
  const { tier } = getChannelCuration(channel);

  if (!primary) return null;

  const primaryIdx = channel.ids.indexOf(primary);
  const effectiveCategory = channel.manualCategory || channel.category;

  const openLogoEditor = () => {
    setBannerDraft(channel.bannerUrl || channel.logoUrl || '');
    setBannerError('');
    setEditingBanner(true);
  };

  const saveBanner = () => {
    const trimmed = bannerDraft.trim();
    if (trimmed && !/^https?:\/\/\S+$/i.test(trimmed)) {
      setBannerError('กรุณากรอก URL ที่ขึ้นต้นด้วย http:// หรือ https://');
      return;
    }
    onUpdateBanner?.(channelKey, trimmed || undefined);
    setBannerError('');
    setEditingBanner(false);
  };

  const clearBanner = () => {
    setBannerDraft('');
    setBannerError('');
    onUpdateBanner?.(channelKey, undefined);
    setEditingBanner(false);
  };

  return (
    <Card className="flex flex-col overflow-hidden transition-colors hover:border-zinc-700">
      {/* ── Card Header (Flat Neutral Surface) ── */}
      <div className="flex items-start gap-3 px-4 py-3.5">
        {/* 36x36 Neutral Logo Tile */}
        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-secondary/50">
          {activeLogoSrc && !imgError ? (
            <img
              src={activeLogoSrc}
              alt={channel.canonicalName}
              className="h-full w-full object-contain p-1"
              loading="lazy"
              onError={() => setImgError(true)}
            />
          ) : (
            <span className="font-mono text-xs font-semibold leading-normal text-muted-foreground">
              {getInitials(channel.canonicalName)}
            </span>
          )}
        </div>

        {/* Title & Metadata */}
        <div className="min-w-0 flex-1">
          <h3
            className="truncate py-0.5 text-sm font-semibold leading-normal text-foreground"
            title={channel.canonicalName}
          >
            {channel.canonicalName}
          </h3>
          <div className="flex items-center gap-1.5 text-xs leading-normal text-muted-foreground">
            <span>{CATEGORY_LABEL[effectiveCategory] || effectiveCategory}</span>
            <span aria-hidden="true">·</span>
            <span>{sourceCount} แหล่ง</span>
            {tier === 'S' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-[11px] font-semibold text-amber-400">Tier S</span>
              </>
            )}
          </div>
        </div>

        {/* Favorite Star */}
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => onToggleFavorite(channelKey)}
          aria-label={channel.favorite ? 'นำออกจากรายการโปรด' : 'เพิ่มในรายการโปรด'}
          title={channel.favorite ? 'นำออกจากรายการโปรด' : 'เพิ่มในรายการโปรด'}
          className={cn(
            'h-9 w-9 shrink-0 sm:h-8 sm:w-8',
            channel.favorite && 'text-amber-400 hover:text-amber-300'
          )}
        >
          <Star className={cn('h-4 w-4', channel.favorite && 'fill-current')} />
        </Button>
      </div>

      {/* ── Optional Custom Logo Editor (triggered from ⋯ menu) ── */}
      {editingBanner && (
        <div className="space-y-2 border-t border-border bg-background/60 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="h-8 min-w-[160px] flex-1 text-xs"
              placeholder="วาง URL โลโก้ (https://...)"
              value={bannerDraft}
              onChange={e => {
                setBannerDraft(e.target.value);
                if (bannerError) setBannerError('');
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') saveBanner();
                if (e.key === 'Escape') setEditingBanner(false);
              }}
              autoFocus
            />
            <Button size="sm" onClick={saveBanner}>
              บันทึก
            </Button>
            {channel.bannerUrl && (
              <Button size="sm" variant="destructive" onClick={clearBanner}>
                ลบ
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setEditingBanner(false)}>
              ยกเลิก
            </Button>
          </div>
          {bannerError && <p className="text-xs text-red-400">{bannerError}</p>}
        </div>
      )}

      {/* ── Primary Stream Section ── */}
      <div className="border-t border-border px-4 py-3">
        <PrimaryStreamBlock
          channelName={channel.canonicalName}
          sid={primary}
          settings={settings}
          engineOnline={engineOnline}
          isTesting={testingCid === sidKey(primary)}
          onTest={() =>
            onTestId(sidKey(primary), {
              streamUrl: primary.streamUrl ?? undefined,
              protocol: primary.protocol,
              streamKind: isInfohashStream(primary) ? 'infohash' : 'content_id',
              channelKey,
              cidIndex: primaryIdx,
            })
          }
          onPin={() => onPinPrimary(channelKey, primaryIdx)}
          onEditLogo={onUpdateBanner ? openLogoEditor : undefined}
          onNotify={onNotify}
          onPlayHls={onPlayHls}
          onPlayAceOverride={onPlayPrimary ? () => onPlayPrimary(channelKey) : undefined}
        />
      </div>

      {/* ── Backups Accordion (Hairline Divided Rows — Zero Nested Cards) ── */}
      {backups.length > 0 && (
        <div className="border-t border-border">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="flex w-full items-center justify-between px-4 py-2 text-xs font-medium leading-normal text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>ลิงก์สำรอง ({backups.length})</span>
            <ChevronDown
              className={cn('h-3.5 w-3.5 transition-transform duration-150', expanded && 'rotate-180')}
            />
          </button>
          {expanded && (
            <div className="divide-y divide-border border-t border-border bg-background/40">
              {backups.map(sid => {
                const idx = channel.ids.indexOf(sid);
                return (
                  <BackupStreamRow
                    key={sidKey(sid)}
                    channelName={channel.canonicalName}
                    sid={sid}
                    settings={settings}
                    engineOnline={engineOnline}
                    isTesting={testingCid === sidKey(sid)}
                    onTest={() =>
                      onTestId(sidKey(sid), {
                        streamUrl: sid.streamUrl ?? undefined,
                        protocol: sid.protocol,
                        streamKind: isInfohashStream(sid) ? 'infohash' : 'content_id',
                        channelKey,
                        cidIndex: idx,
                      })
                    }
                    onPromote={() => onPromote(channelKey, idx)}
                    onNotify={onNotify}
                    onPlayHls={onPlayHls}
                  />
                );
              })}
            </div>
          )}
        </div>
      )}
    </Card>
  );
});
