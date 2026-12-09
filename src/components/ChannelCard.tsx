/* ── ChannelCard — Flat shadcn/ui Control Room Card with LIVE, Now-Playing & Channel Management ── */

import React, { useState, useEffect } from 'react';
import { Star, ChevronDown } from 'lucide-react';
import type { CategoryKey, Channel, ScheduleEvent, StreamID, Settings } from '@/types';
import { getChannelCuration } from '@/utils/curator';
import { isHLSStream, isInfohashStream } from '@/utils/m3u';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { PrimaryStreamBlock } from './channel-card/PrimaryStreamBlock';
import { BackupStreamRow } from './channel-card/BackupStreamRow';
import {
  CATEGORY_LABEL,
  ChannelInlineEditors,
  useChannelInlineEditors,
} from './channel-card/ChannelInlineEditors';

export interface ChannelCardProps {
  channelKey: string;
  channel: Channel;
  settings: Settings;
  engineOnline: boolean;
  testingCid: string | null;
  isFindingBackups?: boolean;
  liveEvent?: ScheduleEvent;
  isLastPlayed?: boolean;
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
  onTestChannelBest?: (channelKey: string) => void;
  onFindMoreBackups?: (channelKey: string) => Promise<void> | void;
  onSwitchNextBackup?: (channelKey: string) => Promise<boolean | void> | void;
  onPinPrimary: (channelKey: string, cidIndex: number) => void;
  onPromote: (channelKey: string, cidIndex: number) => void;
  onUpdateBanner?: (channelKey: string, bannerUrl: string | undefined) => void;
  onSetManualCategory?: (channelKey: string, category: CategoryKey | null) => void;
  onHideChannel?: (channelKey: string) => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onPlayHls?: (title: string, streamUrl: string, channelKey?: string) => void;
  onPlayPrimary?: (channelKey: string) => Promise<boolean | void> | void;
  onPlayBackup?: (channelKey: string, cidIndex: number) => Promise<boolean | void> | void;
}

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
  isFindingBackups = false,
  liveEvent,
  isLastPlayed = false,
  onToggleFavorite,
  onTestId,
  onTestChannelBest,
  onFindMoreBackups,
  onSwitchNextBackup,
  onPinPrimary,
  onPromote,
  onUpdateBanner,
  onSetManualCategory,
  onHideChannel,
  onNotify,
  onPlayHls,
  onPlayPrimary,
  onPlayBackup,
}: ChannelCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [imgError, setImgError] = useState(false);

  const inlineEditors = useChannelInlineEditors({
    channelKey,
    channel,
    onUpdateBanner,
    onSetManualCategory,
    onHideChannel,
    onNotify,
  });

  const rawLogoSrc = channel.bannerUrl || channel.logoUrl || '';
  const activeLogoSrc = /^https?:\/\//i.test(rawLogoSrc) ? rawLogoSrc : '';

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
  const isDead = primary.lastProbe?.rating === 'dead';
  const hasTestableStream = engineOnline || channel.ids.some(id => isHLSStream(id));

  return (
    <Card
      className={cn(
        'flex flex-col overflow-hidden transition-colors',
        liveEvent
          ? 'border-red-500/40 hover:border-red-500/60'
          : isLastPlayed
            ? 'border-primary/50 hover:border-primary/70'
            : isDead
              ? 'border-border/70 opacity-75 hover:border-zinc-700 hover:opacity-100'
              : 'hover:border-zinc-700'
      )}
    >
      {/* ── Live Match Strip (shown when a currently live schedule event links this channel) ── */}
      {liveEvent && (
        <div className="flex items-center gap-2 border-b border-red-500/20 bg-red-500/10 px-4 py-1.5 text-xs leading-normal">
          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] font-semibold text-red-400">
            <span className="h-1.5 w-1.5 rounded-full bg-red-400 pulse-live" />
            LIVE
          </span>
          <span
            className="min-w-0 flex-1 truncate py-0.5 font-medium leading-normal text-foreground"
            title={liveEvent.title}
          >
            {liveEvent.title}
          </span>
          {(liveEvent.scoreText || liveEvent.clockText) && (
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-red-300">
              {[liveEvent.scoreText, liveEvent.clockText].filter(Boolean).join(' · ')}
            </span>
          )}
        </div>
      )}

      {/* ── Card Header (Flat Neutral Surface) ── */}
      <div className="flex items-start gap-3 px-4 py-3.5">
        {/* 36x36 Neutral Logo Tile */}
        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-secondary/50">
          {activeLogoSrc && !imgError ? (
            <img
              src={activeLogoSrc}
              alt={channel.canonicalName}
              referrerPolicy="no-referrer"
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
          <div className="flex items-center gap-1.5">
            <h3
              className="min-w-0 truncate py-0.5 text-sm font-semibold leading-normal text-foreground"
              title={channel.canonicalName}
            >
              {channel.canonicalName}
            </h3>
            {isLastPlayed && (
              <Badge
                variant="outline"
                className="shrink-0 border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[10px] leading-normal text-blue-300"
              >
                ล่าสุด
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs leading-normal text-muted-foreground">
            <span>{CATEGORY_LABEL[effectiveCategory] || effectiveCategory}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{sourceCount} แหล่ง</span>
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

      {/* ── Shared Inline Editors (Logo / Category / Permanent Hide Confirmation) ── */}
      <ChannelInlineEditors channel={channel} state={inlineEditors} />

      {/* ── Primary Stream Section ── */}
      <div className="border-t border-border px-4 py-3">
        <PrimaryStreamBlock
          channelKey={channelKey}
          channelName={channel.canonicalName}
          sid={primary}
          settings={settings}
          engineOnline={engineOnline}
          isTesting={testingCid === sidKey(primary)}
          canTestChannelBest={hasTestableStream}
          hasBackups={backups.length > 0}
          isFindingBackups={isFindingBackups}
          onTest={() =>
            onTestId(sidKey(primary), {
              streamUrl: primary.streamUrl ?? undefined,
              protocol: isHLSStream(primary) ? 'hls' : primary.protocol,
              streamKind: isInfohashStream(primary) ? 'infohash' : 'content_id',
              channelKey,
              cidIndex: primaryIdx,
            })
          }
          onTestChannelBest={onTestChannelBest ? () => onTestChannelBest(channelKey) : undefined}
          onFindMoreBackups={onFindMoreBackups ? () => void onFindMoreBackups(channelKey) : undefined}
          onSwitchNextBackup={onSwitchNextBackup ? () => onSwitchNextBackup(channelKey) : undefined}
          onPin={() => {
            onPinPrimary(channelKey, primaryIdx);
            onNotify?.(primary.isPinned ? 'ยกเลิกปักหมุดหลักแล้ว' : 'ปักหมุดเป็นลิงก์หลักแล้ว', 'info');
          }}
          onEditLogo={onUpdateBanner ? inlineEditors.openLogoEditor : undefined}
          onEditCategory={onSetManualCategory ? inlineEditors.openCategoryEditor : undefined}
          onRequestHide={onHideChannel ? inlineEditors.requestHide : undefined}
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
            <span className="tabular-nums">ลิงก์สำรอง ({backups.length})</span>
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
                        protocol: isHLSStream(sid) ? 'hls' : sid.protocol,
                        streamKind: isInfohashStream(sid) ? 'infohash' : 'content_id',
                        channelKey,
                        cidIndex: idx,
                      })
                    }
                    onPromote={() => {
                      onPromote(channelKey, idx);
                      onNotify?.('ตั้งลิงก์สำรองเป็นลิงก์หลักแล้ว', 'info');
                    }}
                    onNotify={onNotify}
                    onPlayHls={onPlayHls ? (title, url) => onPlayHls(title, url, channelKey) : undefined}
                    onPlayAceOverride={onPlayBackup ? () => onPlayBackup(channelKey, idx) : undefined}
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
