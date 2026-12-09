/* ── DiscoverDialog — Live Stream Discovery Across Public Network & Library (shadcn/ui) ── */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  AlertTriangle,
  Check,
  Loader2,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type { CategoryKey, DiscoverItem, DiscoverSourceSummary } from '@/types';
import { discoverChannels } from '@/api/acedeckApi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { isNativeAndroid } from '@/native/platform';
import { getQualityBadgeStyle, selectTopQualityTags } from '@/components/channel-card/qualityBadge';

export interface DiscoverDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialQuery?: string;
  engineOnline: boolean;
  onAddItem: (item: DiscoverItem) => void;
  onPlayItem: (item: DiscoverItem) => Promise<void> | void;
}

const QUICK_PICKS = [
  'F1 4K',
  'Sky Sports F1',
  'UFC',
  'ONE',
  'Boxing',
  'Premier League',
  'F1',
  'NBA',
  'HBO',
  'Discovery',
  'CNN',
] as const;

const CATEGORY_LABELS: Record<CategoryKey, string> = {
  all: 'ทั้งหมด',
  favorites: 'รายการโปรด',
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

type SearchState = 'idle' | 'loading' | 'results' | 'empty' | 'error';
type OriginFilter = 'all' | 'live' | 'library';

function getItemKey(item: DiscoverItem): string {
  if (item.protocol === 'hls') {
    return `hls:${item.streamUrl || item.name}`;
  }
  return `ace:${(item.cid || item.name).toLowerCase()}`;
}

function formatAvailability(value: number): string {
  const pct = value <= 1 ? Math.round(value * 100) : Math.round(value);
  return `${Math.max(0, Math.min(100, pct))}%`;
}

function normalizeDiscoverItem(raw: Partial<DiscoverItem>): DiscoverItem {
  const name = (raw.name || raw.canonicalName || raw.cid || raw.streamUrl || 'ไม่ระบุชื่อช่อง').trim();
  const canonicalName = (raw.canonicalName || name).trim();
  const protocol: 'acestream' | 'hls' = raw.protocol === 'hls' ? 'hls' : 'acestream';

  return {
    cid: typeof raw.cid === 'string' ? raw.cid : '',
    streamUrl: raw.streamUrl ?? null,
    protocol,
    streamKind: raw.streamKind,
    name,
    canonicalName,
    originalName: typeof raw.originalName === 'string' && raw.originalName.trim() ? raw.originalName.trim() : undefined,
    qualityTags: Array.isArray(raw.qualityTags) ? raw.qualityTags.filter((t): t is string => typeof t === 'string') : undefined,
    regionTags: Array.isArray(raw.regionTags) ? raw.regionTags.filter((t): t is string => typeof t === 'string') : undefined,
    origin: raw.origin === 'live' || raw.origin === 'library' ? raw.origin : undefined,
    sourceName: typeof raw.sourceName === 'string' && raw.sourceName.trim() ? raw.sourceName.trim() : undefined,
    category: (raw.category || 'international') as CategoryKey,
    tier: raw.tier || 'B',
    curationScore: typeof raw.curationScore === 'number' ? raw.curationScore : 0,
    availability: typeof raw.availability === 'number' ? raw.availability : null,
    bitrateKbps: typeof raw.bitrateKbps === 'number' ? raw.bitrateKbps : null,
    logoUrl: raw.logoUrl,
    inLibrary: Boolean(raw.inLibrary),
    channelKey: raw.channelKey || undefined,
  };
}

export const DiscoverDialog: React.FC<DiscoverDialogProps> = ({
  open,
  onOpenChange,
  initialQuery,
  engineOnline,
  onAddItem,
  onPlayItem,
}) => {
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [searchState, setSearchState] = useState<SearchState>('idle');
  const [results, setResults] = useState<DiscoverItem[]>([]);
  const [sourceSummaries, setSourceSummaries] = useState<DiscoverSourceSummary[]>([]);
  const [originFilter, setOriginFilter] = useState<OriginFilter>('all');
  const [liveError, setLiveError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Set<string>>(() => new Set());
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const cancelInFlight = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const runSearch = useCallback(
    async (rawTerm: string) => {
      const trimmed = rawTerm.trim();
      if (trimmed.length < 2) {
        setValidationError('กรุณาพิมพ์คำค้นหาอย่างน้อย 2 ตัวอักษร');
        return;
      }

      setValidationError(null);
      cancelInFlight();

      const controller = new AbortController();
      abortRef.current = controller;

      setActiveQuery(trimmed);
      setOriginFilter('all');
      setSearchState('loading');
      setLiveError(null);
      setRequestError(null);

      try {
        const data = await discoverChannels(trimmed, controller.signal);
        if (controller.signal.aborted) return;

        const normalized = Array.isArray(data.results)
          ? data.results.map(normalizeDiscoverItem)
          : [];

        setResults(normalized);
        setSourceSummaries(Array.isArray(data.sources) ? data.sources : []);
        setLiveError(data.liveError ? String(data.liveError) : null);
        setRequestError(null);
        setSearchState(normalized.length > 0 ? 'results' : 'empty');
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return;
        }
        setResults([]);
        const httpErr = err as Error & { isHttpError?: boolean };
        if (httpErr?.isHttpError) {
          setRequestError(`ไม่สามารถค้นหาช่องสดได้ชั่วคราว (${httpErr.message})`);
        } else if (err instanceof Error && !(err instanceof TypeError) && err.message) {
          setRequestError(`ไม่สามารถค้นหาช่องสดได้ชั่วคราว (${err.message})`);
        } else {
          setRequestError('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ค้นหาได้ กรุณาลองใหม่อีกครั้ง');
        }
        setSearchState('error');
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [cancelInFlight]
  );

  // Sync dialog open/close lifecycle cleanly (prevents stuck loading & stale inLibrary state)
  useEffect(() => {
    if (!open) {
      cancelInFlight();
      setPlayingKey(null);
      setSearchState(prev => (prev === 'loading' ? 'idle' : prev));
      return;
    }

    setAddedIds(new Set());
    setPlayingKey(null);
    setOriginFilter('all');
    setValidationError(null);
    setLiveError(null);
    setRequestError(null);

    const trimmedInitial = initialQuery?.trim() ?? '';
    if (trimmedInitial.length >= 2) {
      setQuery(trimmedInitial);
      void runSearch(trimmedInitial);
    } else {
      setQuery('');
      setActiveQuery('');
      setResults([]);
      setSourceSummaries([]);
      setSearchState('idle');
    }

    return () => {
      cancelInFlight();
    };
  }, [open, initialQuery, runSearch, cancelInFlight]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch(query);
  };

  const handleQuickPick = (keyword: string) => {
    setQuery(keyword);
    void runSearch(keyword);
  };

  const handleAdd = (item: DiscoverItem) => {
    const key = getItemKey(item);
    onAddItem(item);
    setAddedIds(prev => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };

  const handlePlay = async (item: DiscoverItem) => {
    if (playingKey !== null) return;
    const key = getItemKey(item);
    setPlayingKey(key);
    try {
      await onPlayItem(item);
    } finally {
      setPlayingKey(prev => (prev === key ? null : prev));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>ค้นหาช่องสด</DialogTitle>
          <DialogDescription>
            ค้นหาช่องกีฬา มวย หนัง สารคดี และข่าวจากเครือข่ายสาธารณะและคลังช่องของคุณ
          </DialogDescription>
        </DialogHeader>

        {/* Search Controls & Quick-Pick Chips */}
        <div className="space-y-3 border-b border-border px-5 py-4">
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={e => {
                  setQuery(e.target.value);
                  if (validationError) setValidationError(null);
                }}
                placeholder="พิมพ์ชื่อช่อง ลีก หรือรายการ เช่น UFC, Premier League, HBO..."
                aria-label="คำค้นหาช่องสด"
                className="pl-9 pr-9"
                maxLength={80}
              />
              {query.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    if (validationError) setValidationError(null);
                  }}
                  aria-label="ล้างคำค้นหา"
                  title="ล้างคำค้นหา"
                  className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <Button type="submit" disabled={searchState === 'loading'}>
              {searchState === 'loading' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              <span>ค้นหา</span>
            </Button>
          </form>

          {validationError && (
            <p className="text-xs leading-normal text-amber-400">{validationError}</p>
          )}

          {/* Quick-Pick Keyword Chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            {QUICK_PICKS.map(chip => {
              const isSelected = activeQuery.toLowerCase() === chip.toLowerCase();
              return (
                <button
                  key={chip}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => handleQuickPick(chip)}
                  className={cn(
                    'min-h-[34px] rounded-md border px-2.5 py-1 text-xs font-medium leading-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[28px]',
                    isSelected
                      ? 'border-zinc-500 bg-accent text-foreground'
                      : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
                  )}
                >
                  {chip}
                </button>
              );
            })}
          </div>
        </div>

        {/* Results Viewport */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {liveError && (
            <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>
                เครือข่ายค้นหาสาธารณะตอบสนองไม่สำเร็จ ({liveError}) — กำลังแสดงผลที่ตรงกันจากคลังช่องของคุณ
              </span>
            </div>
          )}

          {searchState === 'idle' && (
            <div className="flex flex-col items-center justify-center rounded-md border border-border bg-background px-6 py-12 text-center">
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-md border border-border bg-card text-muted-foreground">
                <Radio className="h-5 w-5" />
              </div>
              <p className="text-sm font-medium leading-normal text-foreground">
                ค้นหาช่องถ่ายทอดสดได้ทันที
              </p>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                พิมพ์ชื่อลีก ทีม กีฬา ช่องหนัง หรือเลือกคำค้นหายอดนิยมด้านบน เพื่อค้นหาทั้งจากเครือข่ายสาธารณะและคลังช่องในเครื่อง
              </p>
            </div>
          )}

          {searchState === 'loading' && (
            <div
              role="status"
              aria-busy="true"
              className="divide-y divide-border rounded-md border border-border bg-background"
            >
              {Array.from({ length: 5 }).map((_, idx) => (
                <div key={idx} className="flex items-center justify-between gap-3 px-3.5 py-3">
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton className="h-4 w-2/5" />
                    <div className="flex items-center gap-2">
                      <Skeleton className="h-4 w-16" />
                      <Skeleton className="h-4 w-10" />
                      <Skeleton className="h-4 w-12" />
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Skeleton className="h-8 w-16" />
                    <Skeleton className="h-8 w-24" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {searchState === 'error' && (
            <div className="flex flex-col items-center justify-center rounded-md border border-red-500/30 bg-red-500/10 px-6 py-10 text-center">
              <AlertTriangle className="mb-2.5 h-6 w-6 text-red-400" />
              <p className="text-sm font-medium leading-normal text-foreground">
                เกิดข้อผิดพลาดในการค้นหา
              </p>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-red-200">
                {requestError || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ค้นหาได้ กรุณาลองใหม่'}
              </p>
              {activeQuery && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void runSearch(activeQuery)}
                  className="mt-4"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>ลองใหม่</span>
                </Button>
              )}
            </div>
          )}

          {searchState === 'empty' && (
            <div className="flex flex-col items-center justify-center rounded-md border border-border bg-background px-6 py-12 text-center">
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-md border border-border bg-card text-muted-foreground">
                <Search className="h-5 w-5" />
              </div>
              <p className="text-sm font-medium leading-normal text-foreground">
                ไม่พบช่องที่ตรงกับคำค้นหา
              </p>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                ลองเปลี่ยนคำค้นหาให้สั้นลง ใช้ชื่อภาษาอังกฤษ หรือเลือกคำค้นหายอดนิยมด้านบน
              </p>
            </div>
          )}

          {searchState === 'results' && (() => {
            const liveCount = results.filter(r => r.origin === 'live').length;
            const libraryCount = results.filter(r => r.origin === 'library').length;
            const visibleResults =
              originFilter === 'all'
                ? results
                : results.filter(r => r.origin === originFilter);

            return (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs leading-normal text-muted-foreground">
                  <span className="tabular-nums">
                    พบ {results.length} ช่องสำหรับ “{activeQuery}”
                  </span>
                  {!engineOnline && (
                    <span>
                      {isNativeAndroid()
                        ? 'Engine ออฟไลน์ — เปิดแอป Ace Stream Engine บนแท็บเล็ต หรือเล่นช่อง HLS ได้ทันที'
                        : 'Engine ออฟไลน์ — ช่อง ACE จะเปิดผ่านลิงก์ acestream://'}
                    </span>
                  )}
                </div>

                {/* Multi-Backend Source Summary Chips */}
                {sourceSummaries.some(s => s.status === 'ok') && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {sourceSummaries
                      .filter(s => s.status !== 'skipped')
                      .map(src => (
                        <Badge
                          key={src.name}
                          variant="outline"
                          className={cn(
                            'font-mono text-[10px] tabular-nums',
                            src.status === 'ok'
                              ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                              : 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                          )}
                        >
                          {src.name}: {src.status === 'ok' ? src.count : 'err'}
                        </Badge>
                      ))}
                  </div>
                )}

                {/* Origin Filter Pills (Live Public Network vs Local Library) */}
                {(liveCount > 0 || libraryCount > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { key: 'all', label: 'ทั้งหมด', count: results.length },
                        { key: 'live', label: 'เครือข่ายสด', count: liveCount },
                        { key: 'library', label: 'ในคลัง', count: libraryCount },
                      ] as const
                    ).map(tab => {
                      const active = originFilter === tab.key;
                      const disabled = tab.key !== 'all' && tab.count === 0;
                      return (
                        <button
                          key={tab.key}
                          type="button"
                          disabled={disabled}
                          aria-pressed={active}
                          onClick={() => setOriginFilter(tab.key)}
                          className={cn(
                            'rounded-md border px-2.5 py-1 text-xs font-medium leading-normal tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40',
                            active
                              ? 'border-zinc-500 bg-accent text-foreground'
                              : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
                          )}
                        >
                          {tab.label} ({tab.count})
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="divide-y divide-border rounded-md border border-border bg-background">
                  {visibleResults.map(item => {
                    const key = getItemKey(item);
                    const isAdded = item.inLibrary || addedIds.has(key);
                    const isPlaying = playingKey === key;
                    const categoryLabel = CATEGORY_LABELS[item.category] || item.category;
                    const isHls = item.protocol === 'hls';

                    return (
                      <div
                        key={key}
                        className="flex flex-col gap-2.5 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div
                            className="truncate py-0.5 text-sm font-medium leading-normal text-foreground"
                            title={item.name}
                          >
                            {item.name}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-xs leading-normal">
                            <span className="text-muted-foreground">{categoryLabel}</span>

                            <Badge variant="outline" className="font-mono text-[11px]">
                              {isHls ? 'HLS' : 'ACE'}
                            </Badge>

                            {(item.regionTags || []).slice(0, 2).map(reg => (
                              <Badge
                                key={reg}
                                variant="outline"
                                className="border-blue-500/30 bg-blue-500/10 font-mono text-[11px] text-blue-300"
                              >
                                {reg}
                              </Badge>
                            ))}

                            {selectTopQualityTags(item.qualityTags, 3).map(tag => {
                              const style = getQualityBadgeStyle(tag);
                              return (
                                <Badge key={tag} variant={style.variant} className={cn('text-[11px]', style.className)}>
                                  {tag}
                                </Badge>
                              );
                            })}

                            {item.origin === 'live' && (
                              <Badge
                                variant="outline"
                                className="border-blue-500/30 bg-blue-500/10 text-[11px] text-blue-300"
                              >
                                {item.sourceName && item.sourceName !== 'Ace Stream API'
                                  ? item.sourceName
                                  : 'เครือข่ายสด'}
                              </Badge>
                            )}

                            {item.origin === 'library' && (
                              <Badge variant="secondary" className="text-[11px]">
                                ในคลัง
                              </Badge>
                            )}

                            {item.tier === 'S' && (
                              <Badge
                                variant="outline"
                                className="border-amber-500/30 bg-amber-500/10 font-mono text-xs text-amber-400"
                              >
                                S
                              </Badge>
                            )}

                            {item.tier === 'A' && (
                              <Badge
                                variant="outline"
                                className="border-emerald-500/25 bg-emerald-500/10 font-mono text-xs text-emerald-400"
                              >
                                A
                              </Badge>
                            )}

                            {typeof item.availability === 'number' && (
                              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                                {formatAvailability(item.availability)}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            variant="contrast"
                            size="sm"
                            disabled={playingKey !== null}
                            onClick={() => void handlePlay(item)}
                            className="h-9 flex-1 sm:h-8 sm:flex-none"
                            title={
                              isHls
                                ? 'เล่นสตรีม HLS'
                                : engineOnline
                                  ? 'เล่นผ่าน Ace Stream Engine'
                                  : isNativeAndroid()
                                    ? 'ต้องเปิด Ace Stream Engine บนแท็บเล็ตหรือ PC เพื่อเล่น'
                                    : 'เปิดลิงก์ acestream://'
                            }
                          >
                            {isPlaying ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Play className="h-3.5 w-3.5 fill-current" />
                            )}
                            <span>{isPlaying ? 'กำลังเปิด...' : 'เล่น'}</span>
                          </Button>

                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isAdded}
                            onClick={() => handleAdd(item)}
                            className="h-9 flex-1 sm:h-8 sm:flex-none"
                          >
                            {isAdded ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-emerald-400" />
                                <span>อยู่ในคลัง</span>
                              </>
                            ) : (
                              <>
                                <Plus className="h-3.5 w-3.5" />
                                <span>เพิ่มเข้าคลัง</span>
                              </>
                            )}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}
        </div>
      </DialogContent>
    </Dialog>
  );
};
