/* ── Compact List View Row for Rapid Channel Scanning ── */

import React, { useState, useEffect } from 'react';
import {
  Play,
  Activity,
  Star,
  Pin,
  Copy,
  Check,
  Tv,
  MoreHorizontal,
  Image as ImageIcon,
  FolderCog,
  EyeOff,
  ChevronDown,
  Loader2,
  SkipForward,
  Zap,
  Radar,
} from 'lucide-react';
import type { CategoryKey, Channel, ScheduleEvent, StreamID, Settings } from '@/types';
import { CATEGORIES } from '@/types';
import { getChannelCuration } from '@/utils/curator';
import { isHLSStream, isInfohashStream } from '@/utils/m3u';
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
import { useStreamActions } from './useStreamActions';
import { HealthBadge } from './HealthBadge';
import { BackupStreamRow } from './BackupStreamRow';

export interface ChannelListRowProps {
  channelKey: string;
  channel: Channel;
  settings: Settings;
  engineOnline: boolean;
  testingCid: string | null;
  findingBackupsKey?: string | null;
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

const ASSIGNABLE_CATEGORIES = CATEGORIES.filter(
  c => c.key !== 'all' && c.key !== 'favorites'
);

const CATEGORY_LABEL: Record<string, string> = Object.fromEntries(
  ASSIGNABLE_CATEGORIES.map(c => [c.key, c.label])
);

function sidKey(sid: StreamID): string {
  return isHLSStream(sid) ? (sid.streamUrl ?? 'hls-unknown') : (sid.cid || 'ace-unknown');
}

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'CH';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export const ChannelListRow: React.NamedExoticComponent<ChannelListRowProps> = React.memo(
  function ChannelListRow({
    channelKey,
    channel,
    settings,
    engineOnline,
    testingCid,
    findingBackupsKey,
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
  }: ChannelListRowProps) {
    const [expanded, setExpanded] = useState(false);
    const [imgError, setImgError] = useState(false);
    const [editingBanner, setEditingBanner] = useState(false);
    const [bannerDraft, setBannerDraft] = useState(channel.bannerUrl || channel.logoUrl || '');
    const [bannerError, setBannerError] = useState('');
    const [editingCategory, setEditingCategory] = useState(false);
    const [categoryDraft, setCategoryDraft] = useState<string>(channel.manualCategory || '');
    const [confirmingHide, setConfirmingHide] = useState(false);
    const [switchingBackup, setSwitchingBackup] = useState(false);

    const rawLogoSrc = channel.bannerUrl || channel.logoUrl || '';
    const activeLogoSrc = /^https?:\/\//i.test(rawLogoSrc) ? rawLogoSrc : '';
    useEffect(() => {
      setImgError(false);
    }, [activeLogoSrc]);

    const primary = channel.ids.find(id => id.isPrimary) || channel.ids[0];
    const backups = channel.ids.filter(id => id !== primary);
    const { tier } = getChannelCuration(channel);

    const primaryIdx = primary ? channel.ids.indexOf(primary) : 0;
    const { isHLS, copied, launching, copyId, downloadVlcPlaylist, playStream } = useStreamActions(
      channel.canonicalName,
      primary || {
        cid: '',
        originalName: channel.canonicalName,
        qualityTags: [],
        sources: [],
        isPrimary: true,
        isPinned: false,
        lastProbe: null,
      },
      settings,
      engineOnline,
      onNotify,
      onPlayHls ? (title, url) => onPlayHls(title, url, channelKey) : undefined,
      onPlayPrimary ? () => onPlayPrimary(channelKey) : undefined
    );

    if (!primary) return null;

    const probe = primary.lastProbe;
    const isDead = probe?.rating === 'dead';
    const canTest = isHLS || engineOnline;
    const isTesting = testingCid === sidKey(primary);
    const effectiveCategory = channel.manualCategory || channel.category;

    const saveBanner = () => {
      const trimmed = bannerDraft.trim();
      if (trimmed && !/^https?:\/\/\S+$/i.test(trimmed)) {
        setBannerError('กรุณากรอก URL ที่ขึ้นต้นด้วย http:// หรือ https://');
        return;
      }
      onUpdateBanner?.(channelKey, trimmed || undefined);
      setBannerError('');
      setEditingBanner(false);
      onNotify?.(trimmed ? 'อัปเดตโลโก้ช่องแล้ว' : 'ลบโลโก้ช่องแล้ว', 'info');
    };

    const clearBanner = () => {
      setBannerDraft('');
      setBannerError('');
      onUpdateBanner?.(channelKey, undefined);
      setEditingBanner(false);
      onNotify?.('ลบโลโก้ช่องแล้ว', 'info');
    };

    const handleSwitchNextBackup = async () => {
      if (!onSwitchNextBackup || switchingBackup) return;
      setSwitchingBackup(true);
      try {
        await onSwitchNextBackup(channelKey);
      } finally {
        setSwitchingBackup(false);
      }
    };

    const saveCategory = () => {
      const nextCat = categoryDraft ? (categoryDraft as CategoryKey) : null;
      onSetManualCategory?.(channelKey, nextCat);
      setEditingCategory(false);
    };

    return (
      <div
        className={cn(
          'transition-colors hover:bg-accent/30',
          liveEvent && 'bg-red-500/5',
          isLastPlayed && !liveEvent && 'bg-primary/5',
          isDead && !liveEvent && 'opacity-75 hover:opacity-100'
        )}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5 sm:flex-nowrap">
          {/* Logo + Name + Meta */}
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-secondary/50">
              {activeLogoSrc && !imgError ? (
                <img
                  src={activeLogoSrc}
                  alt={channel.canonicalName}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain p-0.5"
                  loading="lazy"
                  onError={() => setImgError(true)}
                />
              ) : (
                <span className="font-mono text-[11px] font-semibold text-muted-foreground">
                  {getInitials(channel.canonicalName)}
                </span>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3
                  className="max-w-full truncate py-0.5 text-sm font-medium leading-normal text-foreground"
                  title={channel.canonicalName}
                >
                  {channel.canonicalName}
                </h3>
                {liveEvent && (
                  <Badge variant="live" className="px-1.5 py-0.5 text-[10px] leading-normal" title={liveEvent.title}>
                    <span className="h-1.5 w-1.5 rounded-full bg-red-400 pulse-live" />
                    <span className="max-w-[140px] truncate py-0.5 leading-normal">{liveEvent.title}</span>
                  </Badge>
                )}
                {isLastPlayed && (
                  <Badge
                    variant="outline"
                    className="border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[10px] leading-normal text-blue-300"
                  >
                    ล่าสุด
                  </Badge>
                )}
                {primary.isPinned && (
                  <Badge
                    variant="outline"
                    className="border-amber-500/30 px-1.5 py-0 text-[10px] text-amber-400"
                  >
                    <Pin className="h-2.5 w-2.5" /> ปักหมุด
                  </Badge>
                )}
                {findingBackupsKey === channelKey && (
                  <Badge variant="secondary" className="text-[11px]">
                    <Loader2 className="h-3 w-3 animate-spin text-primary" />
                    <span>กำลังหาลิงก์สำรอง...</span>
                  </Badge>
                )}
                {switchingBackup && (
                  <Badge variant="secondary" className="text-[11px]">
                    <Loader2 className="h-3 w-3 animate-spin text-primary" />
                    <span>กำลังสลับ...</span>
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-normal text-muted-foreground">
                <span>{CATEGORY_LABEL[effectiveCategory] || effectiveCategory}</span>
                {tier === 'S' && <span className="font-mono text-[11px] font-semibold text-amber-400">Tier S</span>}
                <span className="font-mono text-[11px]">{isHLS ? 'HLS' : 'ACE'}</span>
                {(primary.regionTags || []).slice(0, 2).map(reg => (
                  <span key={reg} className="font-mono text-[11px] text-blue-300">
                    {reg}
                  </span>
                ))}
                {probe && probe.rating !== 'untested' && !isHLS && probe.peers >= 0 && (
                  <span className="font-mono text-[11px] tabular-nums">{probe.peers} peers</span>
                )}
                {probe && probe.rating !== 'untested' && probe.startupMs !== null && (
                  <span className="hidden font-mono text-[11px] tabular-nums sm:inline">
                    {isHLS ? `TTFB ${probe.startupMs}ms` : `${(probe.startupMs / 1000).toFixed(1)}s`}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Health + Actions */}
          <div className="flex shrink-0 items-center gap-1.5">
            <HealthBadge probe={probe} compact />

            {backups.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={expanded}
                aria-label={`ดูลิงก์สำรอง (${backups.length})`}
                onClick={() => setExpanded(e => !e)}
                title={`ดูลิงก์สำรอง (${backups.length})`}
                className="h-8 gap-1 px-2 font-mono text-xs tabular-nums text-muted-foreground"
              >
                <span>+{backups.length}</span>
                <ChevronDown className={cn('h-3 w-3 transition-transform', expanded && 'rotate-180')} />
              </Button>
            )}

            <Button
              variant={isDead ? 'outline' : 'contrast'}
              size="sm"
              onClick={playStream}
              disabled={launching || switchingBackup}
              className={cn('h-8 px-3', isDead && 'text-muted-foreground hover:text-foreground')}
            >
              {launching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
              <span>{launching ? 'เปิด...' : 'เล่น'}</span>
            </Button>

            <Button
              variant="outline"
              size="icon-sm"
              onClick={() =>
                onTestId(sidKey(primary), {
                  streamUrl: primary.streamUrl ?? undefined,
                  protocol: isHLSStream(primary) ? 'hls' : primary.protocol,
                  streamKind: isInfohashStream(primary) ? 'infohash' : 'content_id',
                  channelKey,
                  cidIndex: primaryIdx,
                })
              }
              disabled={!canTest || isTesting}
              aria-label="ทดสอบความลื่นไหล"
              title="ทดสอบความลื่นไหล"
            >
              <Activity className={cn('h-3.5 w-3.5', isTesting && 'animate-spin text-primary')} />
            </Button>

            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => onToggleFavorite(channelKey)}
              aria-label={channel.favorite ? 'นำออกจากรายการโปรด' : 'เพิ่มในรายการโปรด'}
              className={cn(channel.favorite && 'text-amber-400 hover:text-amber-300')}
            >
              <Star className={cn('h-4 w-4', channel.favorite && 'fill-current')} />
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="ตัวเลือกเพิ่มเติม">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {backups.length > 0 && onSwitchNextBackup && (
                  <DropdownMenuItem
                    onClick={() => void handleSwitchNextBackup()}
                    disabled={switchingBackup}
                  >
                    {switchingBackup ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                    ) : (
                      <SkipForward className="h-3.5 w-3.5" />
                    )}
                    <span>{switchingBackup ? 'กำลังสลับ...' : 'สลับลิงก์สำรองถัดไป'}</span>
                  </DropdownMenuItem>
                )}
                {backups.length > 0 && onTestChannelBest && (
                  <DropdownMenuItem onClick={() => onTestChannelBest(channelKey)} disabled={!canTest || isTesting}>
                    <Zap className="h-3.5 w-3.5 text-amber-400" />
                    <span>คัดลิงก์ที่ลื่นที่สุด</span>
                  </DropdownMenuItem>
                )}
                {onFindMoreBackups && (
                  <DropdownMenuItem
                    onClick={() => void onFindMoreBackups(channelKey)}
                    disabled={Boolean(findingBackupsKey)}
                  >
                    {findingBackupsKey === channelKey ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                    ) : (
                      <Radar className="h-3.5 w-3.5 text-blue-400" />
                    )}
                    <span>{findingBackupsKey === channelKey ? 'กำลังหาลิงก์สำรอง...' : 'หาลิงก์สำรองเพิ่ม'}</span>
                  </DropdownMenuItem>
                )}
                {(backups.length > 0 || onFindMoreBackups) && <DropdownMenuSeparator />}
                <DropdownMenuItem onClick={downloadVlcPlaylist}>
                  <Tv className="h-3.5 w-3.5" />
                  <span>ดาวน์โหลด .m3u (VLC)</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    onPinPrimary(channelKey, primaryIdx);
                    onNotify?.(
                      primary.isPinned ? 'ยกเลิกปักหมุดหลักแล้ว' : 'ปักหมุดเป็นลิงก์หลักแล้ว',
                      'info'
                    );
                  }}
                >
                  <Pin className="h-3.5 w-3.5" />
                  <span>{primary.isPinned ? 'ยกเลิกปักหมุดหลัก' : 'ปักหมุดเป็นลิงก์หลัก'}</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={copyId}>
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{isHLS ? 'คัดลอก URL สตรีม' : 'คัดลอก Content ID'}</span>
                </DropdownMenuItem>
                {(onUpdateBanner || onSetManualCategory) && <DropdownMenuSeparator />}
                {onUpdateBanner && (
                  <DropdownMenuItem
                    onClick={() => {
                      setEditingCategory(false);
                      setConfirmingHide(false);
                      setBannerDraft(channel.bannerUrl || channel.logoUrl || '');
                      setBannerError('');
                      setEditingBanner(true);
                    }}
                  >
                    <ImageIcon className="h-3.5 w-3.5" />
                    <span>แก้ไขโลโก้ช่อง</span>
                  </DropdownMenuItem>
                )}
                {onSetManualCategory && (
                  <DropdownMenuItem
                    onClick={() => {
                      setEditingBanner(false);
                      setConfirmingHide(false);
                      setCategoryDraft(channel.manualCategory || '');
                      setEditingCategory(true);
                    }}
                  >
                    <FolderCog className="h-3.5 w-3.5" />
                    <span>เปลี่ยนหมวดหมู่</span>
                  </DropdownMenuItem>
                )}
                {onHideChannel && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => {
                        setEditingBanner(false);
                        setEditingCategory(false);
                        setConfirmingHide(true);
                      }}
                      className="text-red-400 focus:bg-red-500/10 focus:text-red-300"
                    >
                      <EyeOff className="h-3.5 w-3.5" />
                      <span>ซ่อนช่องนี้ถาวร</span>
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Inline Editors & Hide Confirmation */}
        {editingBanner && (
          <div
            className="space-y-2 border-t border-border bg-background/60 px-4 py-2.5"
            onKeyDown={e => {
              if (e.key === 'Escape') setEditingBanner(false);
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Input
                className="h-8 min-w-[180px] flex-1 text-xs"
                aria-label="URL โลโก้ช่อง"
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

        {editingCategory && (
          <div
            className="border-t border-border bg-background/60 px-4 py-2.5"
            onKeyDown={e => {
              if (e.key === 'Escape') setEditingCategory(false);
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="เลือกหมวดหมู่ช่อง"
                value={categoryDraft}
                onChange={e => setCategoryDraft(e.target.value)}
                className="h-8 min-w-[160px] flex-1 rounded-md border border-input bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                autoFocus
              >
                <option value="">อัตโนมัติ ({CATEGORY_LABEL[channel.category] || channel.category})</option>
                {ASSIGNABLE_CATEGORIES.map(cat => (
                  <option key={cat.key} value={cat.key}>
                    {cat.label}
                  </option>
                ))}
              </select>
              <Button size="sm" onClick={saveCategory}>
                บันทึก
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditingCategory(false)}>
                ยกเลิก
              </Button>
            </div>
          </div>
        )}

        {confirmingHide && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-t border-red-500/25 bg-red-500/10 px-4 py-2.5"
            onKeyDown={e => {
              if (e.key === 'Escape') setConfirmingHide(false);
            }}
          >
            <p className="text-xs leading-relaxed text-red-200">
              ซ่อนช่อง &ldquo;{channel.canonicalName}&rdquo; ถาวร? (กู้คืนได้ในตั้งค่า)
            </p>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setConfirmingHide(false)} autoFocus>
                ยกเลิก
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => {
                  setConfirmingHide(false);
                  onHideChannel?.(channelKey);
                }}
              >
                ยืนยันซ่อนช่อง
              </Button>
            </div>
          </div>
        )}

        {expanded && backups.length > 0 && (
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
    );
  }
);
