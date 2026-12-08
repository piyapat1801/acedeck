/* ── Compact Backup Stream Row ── */

import React from 'react';
import { Play, Activity, Copy, Check, ArrowUp, Loader2 } from 'lucide-react';
import type { StreamID, Settings } from '@/types';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { useStreamActions } from './useStreamActions';
import { HealthBadge } from './HealthBadge';
import { getQualityBadgeStyle, selectTopQualityTags } from './qualityBadge';

export interface BackupStreamRowProps {
  channelName: string;
  sid: StreamID;
  settings: Settings;
  engineOnline: boolean;
  isTesting: boolean;
  onTest: () => void;
  onPromote: () => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onPlayHls?: (title: string, streamUrl: string) => void;
  onPlayAceOverride?: () => Promise<boolean | void> | void;
}

export const BackupStreamRow: React.FC<BackupStreamRowProps> = ({
  channelName,
  sid,
  settings,
  engineOnline,
  isTesting,
  onTest,
  onPromote,
  onNotify,
  onPlayHls,
  onPlayAceOverride,
}) => {
  const { isHLS, copied, launching, copyId, playStream } = useStreamActions(
    channelName,
    sid,
    settings,
    engineOnline,
    onNotify,
    onPlayHls,
    onPlayAceOverride
  );

  const canTest = isHLS || engineOnline;
  const regionTags = (sid.regionTags || []).slice(0, 2);
  const qualityTags = selectTopQualityTags(sid.qualityTags, 3);
  const probe = sid.lastProbe;
  const shortId = isHLS
    ? (sid.streamUrl && sid.streamUrl.length > 30 ? '…' + sid.streamUrl.slice(-26) : sid.streamUrl || '—')
    : sid.cid
      ? `${sid.cid.slice(0, 8)}…${sid.cid.slice(-4)}`
      : '—';

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <HealthBadge probe={probe} compact />
        <Badge variant="outline" className="px-1.5 py-0 font-mono text-[10px]">
          {isHLS ? 'HLS' : 'ACE'}
        </Badge>
        {regionTags.map(reg => (
          <Badge
            key={reg}
            variant="outline"
            className="border-blue-500/30 bg-blue-500/10 px-1.5 py-0 font-mono text-[10px] text-blue-300"
          >
            {reg}
          </Badge>
        ))}
        {qualityTags.map(tag => {
          const style = getQualityBadgeStyle(tag);
          return (
            <Badge key={tag} variant={style.variant} className={cn('px-1.5 py-0 text-[10px]', style.className)}>
              {tag}
            </Badge>
          );
        })}
        {probe && probe.rating !== 'untested' && probe.avgSpeedKbps > 0 && (
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {!isHLS && probe.peers >= 0 ? `${probe.peers}p · ` : ''}{probe.avgSpeedKbps} KB/s
          </span>
        )}
        <span className="truncate font-mono text-xs text-muted-foreground" title={sid.originalName || (isHLS ? (sid.streamUrl ?? '') : sid.cid)}>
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
