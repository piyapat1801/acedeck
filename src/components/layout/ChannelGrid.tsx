/* ── Channel Grid Content (Loading, Empty, Filtered Empty & Cards Grid) ── */

import React from 'react';
import { Radio, RefreshCw, Compass } from 'lucide-react';
import type { Channel, Settings } from '@/types';
import { ChannelCard } from '@/components/ChannelCard';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { NotifyFn } from '@/hooks/useToast';

export interface ChannelGridProps {
  isLoadingStore: boolean;
  totalChannels: number;
  sourcesCount: number;
  syncing: boolean;
  searchQuery: string;
  sortedKeys: string[];
  visibleCount: number;
  filteredChannels: Record<string, Channel>;
  settings: Settings;
  engineOnline: boolean;
  testingCid: string | null;
  onSyncAll: () => void;
  onOpenSources: () => void;
  onLoadDemo: () => void;
  onResetFilters: () => void;
  onOpenDiscoverWithQuery: (query: string) => void;
  onLoadMore: () => void;
  onToggleFavorite: (channelKey: string) => void;
  onTestId: (
    cidOrKey: string,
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
  onUpdateBanner: (channelKey: string, bannerUrl: string | undefined) => void;
  onNotify: NotifyFn;
  onPlayHls: (title: string, streamUrl: string) => void;
  onPlayPrimary: (channelKey: string) => void;
}

export const ChannelGrid: React.FC<ChannelGridProps> = ({
  isLoadingStore,
  totalChannels,
  sourcesCount,
  syncing,
  searchQuery,
  sortedKeys,
  visibleCount,
  filteredChannels,
  settings,
  engineOnline,
  testingCid,
  onSyncAll,
  onOpenSources,
  onLoadDemo,
  onResetFilters,
  onOpenDiscoverWithQuery,
  onLoadMore,
  onToggleFavorite,
  onTestId,
  onPinPrimary,
  onPromote,
  onUpdateBanner,
  onNotify,
  onPlayHls,
  onPlayPrimary,
}) => (
  <main className="flex-1 overflow-y-auto p-4">
    {isLoadingStore ? (
      /* Loading Skeleton Grid */
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, idx) => (
          <Card key={idx} className="space-y-3 p-4">
            <div className="flex items-center gap-3">
              <Skeleton className="h-9 w-9 rounded-md" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            </div>
            <Skeleton className="h-px w-full" />
            <div className="flex gap-2">
              <Skeleton className="h-5 w-16" />
              <Skeleton className="h-5 w-12" />
            </div>
            <div className="flex gap-2">
              <Skeleton className="h-8 w-20" />
              <Skeleton className="h-8 w-16" />
              <Skeleton className="h-8 w-8" />
            </div>
          </Card>
        ))}
      </div>
    ) : totalChannels === 0 ? (
      /* Empty State (0 channels) — Single Primary CTA */
      <div className="flex h-full flex-col items-center justify-center py-16 text-center">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
          <Radio className="h-6 w-6" />
        </div>
        <h2 className="text-base font-semibold leading-normal text-foreground">
          ยังไม่มีช่องในระบบ
        </h2>
        <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted-foreground">
          {sourcesCount > 0
            ? `มีแหล่งข้อมูลพร้อมใช้งาน ${sourcesCount} รายการ กดซิงค์ทั้งหมดเพื่อดึงรายชื่อช่อง`
            : 'เพิ่มแหล่งข้อมูล M3U / Ace Stream แล้วซิงค์ หรือวาง Content ID เพื่อเริ่มใช้งาน'}
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {sourcesCount > 0 ? (
            <>
              <Button onClick={onSyncAll} disabled={syncing}>
                <RefreshCw className={cn('h-4 w-4', syncing && 'animate-spin')} />
                <span>{syncing ? 'กำลังซิงค์...' : 'ซิงค์ทั้งหมด'}</span>
              </Button>
              <Button variant="outline" onClick={onOpenSources}>
                จัดการแหล่งข้อมูล
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onOpenSources}>เพิ่มแหล่งข้อมูล</Button>
              <Button variant="outline" onClick={onLoadDemo}>
                โหลดข้อมูลตัวอย่าง
              </Button>
            </>
          )}
        </div>
      </div>
    ) : sortedKeys.length === 0 ? (
      /* Filtered Empty State */
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <p className="text-sm font-medium leading-normal text-foreground">
          ไม่พบช่องที่ตรงกับเงื่อนไข
        </p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          ลองเปลี่ยนคำค้นหา หมวดหมู่ หรือปรับระดับการคัดกรอง
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <Button variant="outline" size="sm" onClick={onResetFilters}>
            ล้างตัวกรองทั้งหมด
          </Button>
          {searchQuery.trim().length >= 2 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpenDiscoverWithQuery(searchQuery.trim())}
            >
              <Compass className="h-3.5 w-3.5" />
              <span>ค้นหาช่องสด &ldquo;{searchQuery.trim()}&rdquo;</span>
            </Button>
          )}
        </div>
      </div>
    ) : (
      /* Channel Cards Grid */
      <div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {sortedKeys.slice(0, visibleCount).map(key => (
            <ChannelCard
              key={key}
              channelKey={key}
              channel={filteredChannels[key]}
              settings={settings}
              engineOnline={engineOnline}
              testingCid={testingCid}
              onToggleFavorite={onToggleFavorite}
              onTestId={onTestId}
              onPinPrimary={onPinPrimary}
              onPromote={onPromote}
              onUpdateBanner={onUpdateBanner}
              onNotify={onNotify}
              onPlayHls={onPlayHls}
              onPlayPrimary={onPlayPrimary}
            />
          ))}
        </div>
        {visibleCount < sortedKeys.length && (
          <div className="flex justify-center py-6">
            <Button variant="outline" size="sm" onClick={onLoadMore}>
              โหลดเพิ่ม (+60) — แสดง {visibleCount} จาก {sortedKeys.length} ช่อง
            </Button>
          </div>
        )}
      </div>
    )}
  </main>
);
