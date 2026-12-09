/* ── Primary Stream Block (Status, Telemetry & Action Bar) ── */

import React, { useState } from 'react';
import {
  Play,
  Activity,
  Pin,
  Copy,
  Check,
  Tv,
  MoreHorizontal,
  Image as ImageIcon,
  FolderCog,
  EyeOff,
  Loader2,
  SkipForward,
  Zap,
  Radar,
} from 'lucide-react';
import type { StreamID, Settings } from '@/types';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { isNativeAndroid } from '@/native/platform';
import { useStreamActions } from './useStreamActions';
import { HealthBadge } from './HealthBadge';
import { TelemetrySummary } from './TelemetrySummary';
import { getQualityBadgeStyle, selectTopQualityTags } from './qualityBadge';

export interface PrimaryStreamBlockProps {
  channelKey: string;
  channelName: string;
  sid: StreamID;
  settings: Settings;
  engineOnline: boolean;
  isTesting: boolean;
  canTestChannelBest?: boolean;
  hasBackups?: boolean;
  isFindingBackups?: boolean;
  onTest: () => void;
  onTestChannelBest?: () => void;
  onFindMoreBackups?: () => void;
  onSwitchNextBackup?: () => Promise<boolean | void> | void;
  onPin: () => void;
  onEditLogo?: () => void;
  onEditCategory?: () => void;
  onRequestHide?: () => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onPlayHls?: (title: string, streamUrl: string, channelKey?: string) => void;
  onPlayAceOverride?: () => Promise<boolean | void> | void;
}

export const PrimaryStreamBlock: React.FC<PrimaryStreamBlockProps> = ({
  channelKey,
  channelName,
  sid,
  settings,
  engineOnline,
  isTesting,
  canTestChannelBest,
  hasBackups = false,
  isFindingBackups = false,
  onTest,
  onTestChannelBest,
  onFindMoreBackups,
  onSwitchNextBackup,
  onPin,
  onEditLogo,
  onEditCategory,
  onRequestHide,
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
    onPlayHls ? (title, url) => onPlayHls(title, url, channelKey) : undefined,
    onPlayAceOverride
  );

  const [switchingBackup, setSwitchingBackup] = useState(false);

  const handleSwitchNextBackup = async () => {
    if (!onSwitchNextBackup || switchingBackup) return;
    setSwitchingBackup(true);
    try {
      await onSwitchNextBackup();
    } finally {
      setSwitchingBackup(false);
    }
  };

  const probe = sid.lastProbe;
  const isDead = probe?.rating === 'dead';
  const canTest = isHLS || engineOnline;
  const qualityTags = selectTopQualityTags(sid.qualityTags, 3);
  const regionTags = (sid.regionTags || []).slice(0, 2);

  return (
    <div className="space-y-2.5">
      {/* Status & Protocol Row (single protocol badge — no duplication) */}
      <div className="flex flex-wrap items-center gap-1.5">
        <HealthBadge probe={probe} />
        <Badge variant="outline" className="font-mono text-[11px]">
          {isHLS ? 'HLS' : 'ACE'}
        </Badge>
        {regionTags.map(reg => (
          <Badge
            key={reg}
            variant="outline"
            className="border-blue-500/30 bg-blue-500/10 font-mono text-[11px] text-blue-300"
          >
            {reg}
          </Badge>
        ))}
        {qualityTags.map(tag => {
          const style = getQualityBadgeStyle(tag);
          return (
            <Badge key={tag} variant={style.variant} className={cn('text-[11px]', style.className)}>
              {tag}
            </Badge>
          );
        })}
        {sid.isPinned && (
          <Badge variant="outline" className="border-amber-500/30 text-amber-400">
            <Pin className="h-3 w-3" />
            ปักหมุด
          </Badge>
        )}
        {isFindingBackups && (
          <Badge variant="secondary" className="text-[11px]">
            <Loader2 className="h-3 w-3 animate-spin text-primary" />
            <span>กำลังหาลิงก์สำรอง...</span>
          </Badge>
        )}
        {playErr && <span className="text-xs font-medium text-red-400">{playErr}</span>}
      </div>

      {/* Telemetry / Stream Identifier (visible on mobile & desktop) */}
      <TelemetrySummary sid={sid} isHLS={isHLS} />

      {/* Always-visible Action Bar */}
      <div className="flex items-center gap-1.5 pt-0.5">
        <Button
          variant={isDead ? 'outline' : 'contrast'}
          size="sm"
          onClick={playStream}
          disabled={launching || switchingBackup}
          className={cn(
            'h-9 flex-1 sm:h-8 sm:flex-none sm:px-3.5',
            isDead && 'text-muted-foreground hover:text-foreground'
          )}
        >
          {launching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
          <span>{launching ? 'กำลังเปิด...' : 'เล่น'}</span>
        </Button>

        <Button
          variant="outline"
          size="sm"
          onClick={downloadVlcPlaylist}
          title={
            isNativeAndroid()
              ? 'เปิดสตรีมในแอป VLC บนแท็บเล็ต'
              : 'ดาวน์โหลดไฟล์ .m3u สำหรับ VLC / Ace Player'
          }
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

        {hasBackups && onSwitchNextBackup && (
          <Button
            variant="outline"
            size="icon-sm"
            onClick={() => void handleSwitchNextBackup()}
            disabled={launching || switchingBackup}
            aria-label="สลับลิงก์สำรองถัดไป"
            title={switchingBackup ? 'กำลังสลับลิงก์สำรอง...' : 'กระตุก? สลับไปลิงก์สำรองถัดไปทันที'}
            className="h-9 w-9 sm:h-8 sm:w-8"
          >
            {switchingBackup ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <SkipForward className="h-3.5 w-3.5" />
            )}
          </Button>
        )}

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
            {onTestChannelBest && hasBackups && (
              <DropdownMenuItem
                onClick={onTestChannelBest}
                disabled={!(canTestChannelBest ?? canTest) || isTesting}
              >
                <Zap className="h-3.5 w-3.5 text-amber-400" />
                <span>คัดลิงก์ที่ลื่นที่สุด</span>
              </DropdownMenuItem>
            )}
            {onFindMoreBackups && (
              <DropdownMenuItem
                onClick={onFindMoreBackups}
                disabled={isFindingBackups}
              >
                {isFindingBackups ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                ) : (
                  <Radar className="h-3.5 w-3.5 text-blue-400" />
                )}
                <span>{isFindingBackups ? 'กำลังหาลิงก์สำรอง...' : 'หาลิงก์สำรองเพิ่ม'}</span>
              </DropdownMenuItem>
            )}
            {((onTestChannelBest && hasBackups) || onFindMoreBackups) && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={onPin}>
              <Pin className="h-3.5 w-3.5" />
              <span>{sid.isPinned ? 'ยกเลิกปักหมุดหลัก' : 'ปักหมุดเป็นลิงก์หลัก'}</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={copyId}>
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{isHLS ? 'คัดลอก URL สตรีม' : 'คัดลอก Content ID'}</span>
            </DropdownMenuItem>
            {(onEditLogo || onEditCategory) && <DropdownMenuSeparator />}
            {onEditLogo && (
              <DropdownMenuItem onClick={onEditLogo}>
                <ImageIcon className="h-3.5 w-3.5" />
                <span>แก้ไขโลโก้ช่อง</span>
              </DropdownMenuItem>
            )}
            {onEditCategory && (
              <DropdownMenuItem onClick={onEditCategory}>
                <FolderCog className="h-3.5 w-3.5" />
                <span>เปลี่ยนหมวดหมู่</span>
              </DropdownMenuItem>
            )}
            {onRequestHide && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={onRequestHide}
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
  );
};
