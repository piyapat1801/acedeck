/* ── ChannelCard — Flat shadcn/ui Control Room Card (Zero AI Slop) ── */

import React, { useState, useEffect, useRef } from 'react';
import {
  Play,
  Activity,
  Pin,
  Copy,
  Check,
  Star,
  ChevronDown,
  Tv,
  ArrowUp,
  MoreHorizontal,
  Image as ImageIcon,
  Loader2,
} from 'lucide-react';
import type { Channel, StreamID, TelemetryResult, Settings } from '@/types';
import { getChannelCuration } from '@/utils/curator';
import { buildSingleChannelM3U, downloadM3U, isHLSStream, isInfohashStream } from '@/utils/m3u';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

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

/* ── Shared Playback & Clipboard Hook ── */

function useStreamActions(
  channelName: string,
  sid: StreamID,
  settings: Settings,
  engineOnline: boolean,
  onNotify?: (message: string, tone?: 'info' | 'error') => void,
  onPlayHls?: (title: string, streamUrl: string) => void,
  onPlayAceOverride?: () => Promise<void> | void
) {
  const [copied, setCopied] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [playErr, setPlayErr] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const errTimerRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    return () => {
      clearTimeout(copyTimerRef.current);
      clearTimeout(errTimerRef.current);
    };
  }, []);

  const isHLS = isHLSStream(sid);
  const isInfohash = isInfohashStream(sid);
  const copyValue = isHLS ? (sid.streamUrl ?? '') : sid.cid;

  const copyId = () => {
    const finish = () => {
      setCopied(true);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
      onNotify?.(isHLS ? 'คัดลอกลิงก์ HLS แล้ว' : 'คัดลอก Content ID แล้ว', 'info');
    };
    const fallbackCopy = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = copyValue;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        finish();
      } catch {}
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(copyValue).then(finish).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  };

  const downloadVlcPlaylist = () => {
    const m3u = buildSingleChannelM3U(sid.originalName || channelName, sid, settings);
    const safeName = (sid.originalName || channelName).replace(/[^a-zA-Z0-9]/g, '_');
    downloadM3U(m3u, `${safeName}${isHLS ? '_hls' : ''}.m3u`);
  };

  const playStream = async () => {
    if (isHLS) {
      if (sid.streamUrl) {
        if (onPlayHls) {
          onPlayHls(channelName, sid.streamUrl);
        } else if (/^https?:\/\//i.test(sid.streamUrl)) {
          window.open(sid.streamUrl, '_blank', 'noopener,noreferrer');
        }
      }
      return;
    }
    setPlayErr(null);
    if (onPlayAceOverride) {
      setLaunching(true);
      try {
        await onPlayAceOverride();
      } finally {
        setLaunching(false);
      }
      return;
    }
    if (engineOnline) {
      setLaunching(true);
      try {
        const res = await fetch('/api/engine/play', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cid: sid.cid,
            streamKind: isInfohash ? 'infohash' : 'content_id',
          }),
        });
        const data = res.ok ? await res.json() : null;
        setLaunching(false);
        if (data?.ok) return;
        if (data?.dead) {
          setPlayErr('ออฟไลน์');
          onNotify?.(`ช่อง ${channelName} ออฟไลน์อยู่ในขณะนี้`, 'error');
          clearTimeout(errTimerRef.current);
          errTimerRef.current = setTimeout(() => setPlayErr(null), 3500);
          return;
        }
      } catch {
        setLaunching(false);
      }
    }
    if (isInfohash) {
      downloadVlcPlaylist();
    } else {
      window.open(`acestream://${sid.cid}`, '_blank', 'noopener,noreferrer');
    }
  };

  return { isHLS, copied, launching, playErr, copyId, downloadVlcPlaylist, playStream };
}

/* ── Primary Stream Block ── */

const PrimaryStreamBlock: React.FC<{
  channelName: string;
  sid: StreamID;
  settings: Settings;
  engineOnline: boolean;
  isTesting: boolean;
  onTest: () => void;
  onPin: () => void;
  onEditLogo?: () => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onPlayHls?: (title: string, streamUrl: string) => void;
  onPlayAceOverride?: () => Promise<void> | void;
}> = ({
  channelName,
  sid,
  settings,
  engineOnline,
  isTesting,
  onTest,
  onPin,
  onEditLogo,
  onNotify,
  onPlayHls,
  onPlayAceOverride,
}) => {
  const { isHLS, copied, launching, playErr, copyId, downloadVlcPlaylist, playStream } = useStreamActions(
    channelName,
    sid,
    settings,
    engineOnline,
    onNotify,
    onPlayHls,
    onPlayAceOverride
  );

  const probe = sid.lastProbe;
  const canTest = isHLS || engineOnline;
  const qualityTags = (sid.qualityTags || []).slice(0, 2);

  return (
    <div className="space-y-2.5">
      {/* Status & Protocol Row (single protocol badge — no duplication) */}
      <div className="flex flex-wrap items-center gap-1.5">
        <HealthBadge probe={probe} />
        <Badge variant="outline" className="font-mono text-[11px]">
          {isHLS ? 'HLS' : 'ACE'}
        </Badge>
        {qualityTags.map(tag => (
          <Badge key={tag} variant="secondary" className="font-mono text-[11px]">
            {tag}
          </Badge>
        ))}
        {sid.isPinned && (
          <Badge variant="outline" className="border-amber-500/30 text-amber-400">
            <Pin className="h-3 w-3" />
            ปักหมุด
          </Badge>
        )}
        {playErr && <span className="text-xs font-medium text-red-400">{playErr}</span>}
      </div>

      {/* Telemetry / Stream Identifier (visible on mobile & desktop) */}
      <TelemetrySummary sid={sid} isHLS={isHLS} />

      {/* Always-visible Action Bar */}
      <div className="flex items-center gap-1.5 pt-0.5">
        <Button
          variant="contrast"
          size="sm"
          onClick={playStream}
          disabled={launching}
          className="h-9 flex-1 sm:h-8 sm:flex-none sm:px-3.5"
        >
          {launching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
          <span>{launching ? 'กำลังเปิด...' : 'เล่น'}</span>
        </Button>

        <Button
          variant="outline"
          size="sm"
          onClick={downloadVlcPlaylist}
          title="ดาวน์โหลดไฟล์ .m3u สำหรับ VLC / Ace Player"
          className="h-9 sm:h-8"
        >
          <Tv className="h-3.5 w-3.5" />
          <span>VLC</span>
        </Button>

        <Button
          variant="outline"
          size="icon-sm"
          onClick={onTest}
          disabled={!canTest || isTesting}
          aria-label="ทดสอบความลื่นไหล"
          title={
            isTesting
              ? 'กำลังทดสอบ...'
              : isHLS
                ? 'ทดสอบลิงก์ HLS'
                : engineOnline
                  ? 'ทดสอบสตรีมตอนนี้'
                  : 'Engine ออฟไลน์ — ตั้งค่าเพื่อทดสอบ Ace Stream'
          }
          className="h-9 w-9 sm:h-8 sm:w-8"
        >
          <Activity className={cn('h-3.5 w-3.5', isTesting && 'animate-spin text-primary')} />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="ตัวเลือกเพิ่มเติม"
              className="ml-auto h-9 w-9 sm:h-8 sm:w-8"
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onPin}>
              <Pin className="h-3.5 w-3.5" />
              <span>{sid.isPinned ? 'ยกเลิกปักหมุดหลัก' : 'ปักหมุดเป็นลิงก์หลัก'}</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={copyId}>
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{isHLS ? 'คัดลอก URL สตรีม' : 'คัดลอก Content ID'}</span>
            </DropdownMenuItem>
            {onEditLogo && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={onEditLogo}>
                  <ImageIcon className="h-3.5 w-3.5" />
                  <span>แก้ไขโลโก้ช่อง</span>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
};

/* ── Compact Backup Row ── */

const BackupStreamRow: React.FC<{
  channelName: string;
  sid: StreamID;
  settings: Settings;
  engineOnline: boolean;
  isTesting: boolean;
  onTest: () => void;
  onPromote: () => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onPlayHls?: (title: string, streamUrl: string) => void;
}> = ({ channelName, sid, settings, engineOnline, isTesting, onTest, onPromote, onNotify, onPlayHls }) => {
  const { isHLS, copied, launching, copyId, playStream } = useStreamActions(
    channelName,
    sid,
    settings,
    engineOnline,
    onNotify,
    onPlayHls
  );

  const canTest = isHLS || engineOnline;
  const shortId = isHLS
    ? (sid.streamUrl && sid.streamUrl.length > 34 ? '…' + sid.streamUrl.slice(-30) : sid.streamUrl || '—')
    : sid.cid
      ? `${sid.cid.slice(0, 8)}…${sid.cid.slice(-4)}`
      : '—';

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <HealthBadge probe={sid.lastProbe} compact />
        <span className="truncate font-mono text-xs text-muted-foreground" title={isHLS ? (sid.streamUrl ?? '') : sid.cid}>
          {shortId}
        </span>
      </div>

      <div className="flex items-center gap-1">
        <Button
          variant="outline"
          size="icon-sm"
          onClick={playStream}
          disabled={launching}
          aria-label="เล่นลิงก์สำรอง"
          title="เล่น"
          className="h-9 w-9 sm:h-8 sm:w-8"
        >
          {launching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onTest}
          disabled={!canTest || isTesting}
          aria-label="ทดสอบลิงก์สำรอง"
          title="ทดสอบ"
          className="h-9 w-9 sm:h-8 sm:w-8"
        >
          <Activity className={cn('h-3.5 w-3.5', isTesting && 'animate-spin text-primary')} />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onPromote}
          aria-label="ตั้งเป็นลิงก์หลัก"
          title="ตั้งเป็นลิงก์หลัก"
          className="h-9 w-9 sm:h-8 sm:w-8"
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={copyId}
          aria-label="คัดลอก"
          title="คัดลอก"
          className="h-9 w-9 sm:h-8 sm:w-8"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
        </Button>
      </div>
    </div>
  );
};

/* ── Telemetry Line ── */

const TelemetrySummary: React.FC<{ sid: StreamID; isHLS: boolean }> = ({ sid, isHLS }) => {
  const probe = sid.lastProbe;
  if (probe && probe.rating !== 'untested') {
    const parts: string[] = [];
    if (!isHLS && probe.peers >= 0) parts.push(`${probe.peers} peers`);
    if (!isHLS && probe.avgSpeedKbps > 0) parts.push(`${probe.avgSpeedKbps} KB/s`);
    if (probe.startupMs !== null) {
      parts.push(isHLS ? `TTFB ${probe.startupMs}ms` : `${(probe.startupMs / 1000).toFixed(1)}s`);
    }
    if (parts.length > 0) {
      return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-muted-foreground">
          {parts.map((part, i) => (
            <span key={i}>{part}</span>
          ))}
        </div>
      );
    }
  }

  const label = isHLS
    ? (sid.streamUrl && sid.streamUrl.length > 46 ? '…' + sid.streamUrl.slice(-42) : sid.streamUrl || '—')
    : sid.cid
      ? `${sid.cid.slice(0, 10)}…${sid.cid.slice(-6)}`
      : '—';

  return (
    <div className="truncate font-mono text-xs text-muted-foreground" title={isHLS ? (sid.streamUrl ?? '') : sid.cid}>
      {label}
    </div>
  );
};

/* ── Health Status Badge ── */

const HealthBadge: React.FC<{ probe: TelemetryResult | null; compact?: boolean }> = ({ probe, compact }) => {
  if (!probe || probe.rating === 'untested') {
    return (
      <Badge variant="outline" className="text-xs">
        ยังไม่ทดสอบ
      </Badge>
    );
  }

  const variant =
    probe.rating === 'smooth' ? 'smooth' : probe.rating === 'unstable' ? 'unstable' : 'dead';

  const label =
    probe.rating === 'smooth' ? 'ลื่นไหล' : probe.rating === 'unstable' ? 'ไม่เสถียร' : 'ออฟไลน์';

  return (
    <Badge variant={variant} className="text-xs">
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          probe.rating === 'smooth' && 'bg-emerald-400',
          probe.rating === 'unstable' && 'bg-amber-400',
          probe.rating === 'dead' && 'bg-red-400'
        )}
      />
      <span className="font-mono">{probe.score}</span>
      {!compact && <span>{label}</span>}
    </Badge>
  );
};
