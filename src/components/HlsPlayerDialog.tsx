/* ── HlsPlayerDialog — Inline HLS Live Stream Player (Smoothed Buffer + Stall/Audio-Only Guard + Backup Switcher) ── */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import type HlsType from 'hls.js';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RotateCcw,
  SkipForward,
  Tv,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { isNativeAndroid, isNativePlatform } from '@/native/platform';

export interface HlsBackupOption {
  cidIndex: number;
  label: string;
  protocol: 'hls' | 'acestream';
  streamUrl?: string | null;
  regionTags?: string[];
  qualityTags?: string[];
  rating?: string;
  score?: number;
}

export interface HlsPlayerTarget {
  title: string;
  streamUrl: string;
  channelKey?: string;
  activeCidIndex?: number;
  backups?: HlsBackupOption[];
}

export interface HlsPlayerDialogProps {
  target: HlsPlayerTarget | null;
  onClose: () => void;
  onDownloadM3U: (title: string, streamUrl: string) => void;
  onSwitchNextBackup?: (channelKey: string) => Promise<boolean | void> | void;
  onSelectBackup?: (channelKey: string, cidIndex: number) => Promise<boolean | void> | void;
  onFatalError?: (channelKey: string, cidIndex: number) => Promise<boolean> | boolean;
  onPlaybackHealthy?: (channelKey: string, cidIndex: number) => void;
}

type PlayerStatus = 'loading' | 'ready' | 'playing' | 'error';

const DEFAULT_PLAYBACK_ERROR =
  'ไม่สามารถเล่นสตรีมนี้ในเบราว์เซอร์ได้ (ต้นทางอาจออฟไลน์ ถูกบล็อกภูมิภาค หรือรูปแบบไม่รองรับ)';
const AUDIO_ONLY_ERROR = 'สตรีมนี้มีแต่เสียง ไม่มีภาพ (Audio-only)';

const MAX_NETWORK_RECOVERIES = 2;
const NETWORK_RECOVERY_WINDOW_MS = 25000;
const HEALTHY_RESET_MS = 20000;
const STALL_TIMEOUT_MS = 11000;
const MAX_MEDIA_RECOVERIES = 2;
const FATAL_HTTP_CODES = new Set([401, 403, 410, 451]);

export const HlsPlayerDialog: React.FC<HlsPlayerDialogProps> = ({
  target,
  onClose,
  onDownloadM3U,
  onSwitchNextBackup,
  onSelectBackup,
  onFatalError,
  onPlaybackHealthy,
}) => {
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [status, setStatus] = useState<PlayerStatus>('loading');
  const [resolution, setResolution] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [retryNonce, setRetryNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [switchingBackup, setSwitchingBackup] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const networkRecoveryTimesRef = useRef<number[]>([]);
  const sawVideoTrackRef = useRef(false);
  const healthyReportedRef = useRef(false);
  const onFatalErrorRef = useRef(onFatalError);
  onFatalErrorRef.current = onFatalError;
  const onPlaybackHealthyRef = useRef(onPlaybackHealthy);
  onPlaybackHealthyRef.current = onPlaybackHealthy;
  const targetRef = useRef(target);
  targetRef.current = target;

  const streamUrl = target?.streamUrl ?? '';
  const playKey = streamUrl ? `${streamUrl}::${retryNonce}` : '';
  const isSafeHttpUrl = Boolean(target && /^https?:\/\//i.test(target.streamUrl));
  const backups = target?.backups ?? [];
  const hasAlternateBackups = Boolean(target?.channelKey && backups.length > 1);

  const attachVideoRef = useCallback((node: HTMLVideoElement | null) => {
    setVideoEl(node);
  }, []);

  useEffect(() => {
    return () => {
      clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setCopied(false);
    setCopyError(false);
    setStatus('loading');
    setResolution(null);
    setErrorMsg('');
  }, [streamUrl]);

  useEffect(() => {
    if (!playKey || !streamUrl || !videoEl) return;

    const video = videoEl;
    let hls: HlsType | null = null;
    let mediaRecoveryCount = 0;
    let active = true;
    let failoverTriggered = false;
    let hasPlayed = false;
    let watchdogArmed = false;
    let lastObservedTime = 0;
    let lastProgressAt = Date.now();
    let lastErrorAt = 0;
    let consecutiveStallEvents = 0;
    let audioCheckTimer: ReturnType<typeof setTimeout> | undefined;
    let stallWatchdogTimer: ReturnType<typeof setInterval> | undefined;

    networkRecoveryTimesRef.current = [];
    sawVideoTrackRef.current = false;
    healthyReportedRef.current = false;
    setStatus('loading');
    setResolution(null);
    setErrorMsg('');

    const clearWatchdogs = () => {
      if (audioCheckTimer) {
        clearTimeout(audioCheckTimer);
        audioCheckTimer = undefined;
      }
      if (stallWatchdogTimer) {
        clearInterval(stallWatchdogTimer);
        stallWatchdogTimer = undefined;
      }
    };

    const reportPlaybackHealthyIfVideo = () => {
      if (!active || video.videoWidth <= 0) return;
      sawVideoTrackRef.current = true;
      if (healthyReportedRef.current) return;
      const curTarget = targetRef.current;
      if (curTarget?.channelKey && typeof curTarget.activeCidIndex === 'number') {
        healthyReportedRef.current = true;
        onPlaybackHealthyRef.current?.(curTarget.channelKey, curTarget.activeCidIndex);
      }
    };

    const updateResolutionFromVideo = () => {
      if (!active) return;
      if (video.videoHeight > 0) {
        setResolution(`${video.videoHeight}p`);
      }
      reportPlaybackHealthyIfVideo();
    };

    const triggerFatalFailover = async (customErrorMsg?: string) => {
      if (failoverTriggered || !active) return;
      failoverTriggered = true;
      clearWatchdogs();

      if (hls) {
        hls.destroy();
        hls = null;
      }

      const curTarget = targetRef.current;
      if (
        curTarget?.channelKey &&
        typeof curTarget.activeCidIndex === 'number' &&
        onFatalErrorRef.current
      ) {
        setStatus('loading');
        const switched = await onFatalErrorRef.current(
          curTarget.channelKey,
          curTarget.activeCidIndex
        );
        if (switched) return;
      }

      if (!active) return;
      setStatus('error');
      setErrorMsg(customErrorMsg || DEFAULT_PLAYBACK_ERROR);
    };

    const attemptNetworkRecovery = (): boolean => {
      if (!hls || !active) return false;
      const now = Date.now();
      networkRecoveryTimesRef.current = networkRecoveryTimesRef.current.filter(
        ts => now - ts < NETWORK_RECOVERY_WINDOW_MS
      );
      if (networkRecoveryTimesRef.current.length >= MAX_NETWORK_RECOVERIES) {
        return false;
      }
      networkRecoveryTimesRef.current.push(now);
      lastErrorAt = now;
      // Jump to live edge (-1) instead of retrying the same expired 404 segment repeatedly
      hls.startLoad(-1);
      return true;
    };

    const armWatchdogIfStarted = () => {
      if (!active || watchdogArmed || !hasPlayed || video.currentTime <= 0) return;
      watchdogArmed = true;
      lastObservedTime = video.currentTime;
      lastProgressAt = Date.now();

      stallWatchdogTimer = setInterval(() => {
        if (!active || !hls) return;
        const now = Date.now();
        if (video.paused || video.ended) {
          lastObservedTime = video.currentTime;
          lastProgressAt = now;
          return;
        }
        if (video.currentTime > lastObservedTime + 0.05) {
          lastObservedTime = video.currentTime;
          lastProgressAt = now;
          consecutiveStallEvents = 0;
          reportPlaybackHealthyIfVideo();
          if (now - lastErrorAt >= HEALTHY_RESET_MS) {
            networkRecoveryTimesRef.current = [];
            mediaRecoveryCount = 0;
          }
        } else if (now - lastProgressAt >= STALL_TIMEOUT_MS) {
          lastProgressAt = now;
          if (!attemptNetworkRecovery()) {
            void triggerFatalFailover();
          }
        }
      }, 2000);
    };

    const handlePlaying = () => {
      if (!active) return;
      hasPlayed = true;
      setStatus('playing');
      updateResolutionFromVideo();
      armWatchdogIfStarted();

      if (!audioCheckTimer && !sawVideoTrackRef.current) {
        audioCheckTimer = setTimeout(() => {
          audioCheckTimer = undefined;
          if (!active) return;
          if (
            !video.paused &&
            video.currentTime > 0 &&
            video.videoWidth === 0 &&
            video.videoHeight === 0 &&
            !sawVideoTrackRef.current
          ) {
            void triggerFatalFailover(AUDIO_ONLY_ERROR);
          }
        }, 3000);
      }
    };

    const handleTimeUpdate = () => {
      if (!active) return;
      if (hasPlayed && video.currentTime > 0) {
        armWatchdogIfStarted();
      }
      if (video.videoWidth > 0) {
        reportPlaybackHealthyIfVideo();
      }
    };

    const handleCanPlay = () => {
      if (!active) return;
      updateResolutionFromVideo();
      if (!video.paused) {
        setStatus(prev => (prev === 'loading' || prev === 'ready' ? 'playing' : prev));
      } else {
        setStatus(prev => (prev === 'loading' ? 'ready' : prev));
      }
    };

    const handleNativeError = () => {
      if (!active) return;
      void triggerFatalFailover();
    };

    video.addEventListener('playing', handlePlaying);
    video.addEventListener('timeupdate', handleTimeUpdate);
    video.addEventListener('canplay', handleCanPlay);
    video.addEventListener('loadedmetadata', updateResolutionFromVideo);
    video.addEventListener('resize', updateResolutionFromVideo);

    const setupPlayer = async () => {
      try {
        const { default: Hls } = await import('hls.js');
        if (!active) return;

        if (Hls.isSupported()) {
          // On native Android, wrap default XHR loader with CapacitorHttp fallback for CORS-blocked IPTV streams.
          // On desktop web, route cross-origin HLS requests through AceDeck's local /api/hls-proxy to bypass CORS.
          let loader = Hls.DefaultConfig.loader;
          if (isNativeAndroid()) {
            const { createCapacitorHlsLoader } = await import('@/native/capacitorHlsLoader');
            if (!active) return;
            loader = createCapacitorHlsLoader(Hls.DefaultConfig.loader);
          } else if (!isNativePlatform()) {
            const { createWebProxyHlsLoader } = await import('@/utils/webProxyHlsLoader');
            if (!active) return;
            loader = createWebProxyHlsLoader(Hls.DefaultConfig.loader);
          }
          // Stability-tuned live buffering: liveSyncDurationCount=2 stays inside short CDN windows
          // while lowLatencyMode=false + 30s maxBuffer prevents micro-stutters on public IPTV
          hls = new Hls({
            loader,
            enableWorker: true,
            lowLatencyMode: false,
            liveSyncDurationCount: 2,
            liveMaxLatencyDurationCount: 6,
            maxBufferLength: 30,
            maxMaxBufferLength: 60,
            backBufferLength: 30,
            fragLoadingMaxRetry: 2,
            fragLoadingRetryDelay: 1000,
            manifestLoadingMaxRetry: 2,
            levelLoadingMaxRetry: 2,
          });

          hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
            if (!active) return;

            if (
              data.levels &&
              data.levels.length > 0 &&
              data.levels.every(
                l =>
                  !l.videoCodec &&
                  !l.height &&
                  !l.width &&
                  (Boolean(l.audioCodec) || /tracks-a\d+/i.test(l.url?.[0] || ''))
              )
            ) {
              void triggerFatalFailover(AUDIO_ONLY_ERROR);
              return;
            }

            const firstLevel = data.levels?.[hls?.currentLevel ?? 0] ?? data.levels?.[0];
            if (firstLevel?.height && firstLevel.height > 0) {
              setResolution(`${firstLevel.height}p`);
            }
            video.play().catch(() => {
              // Autoplay may be blocked by browser policy; user can start via native controls.
            });
          });

          hls.on(Hls.Events.FRAG_PARSING_INIT_SEGMENT, (_event, data) => {
            if (!active) return;
            const parsed = data as {
              id?: string;
              tracks?: { video?: unknown; audio?: unknown };
            };
            if (parsed.tracks?.video) {
              sawVideoTrackRef.current = true;
            } else if (
              parsed.id !== 'audio' &&
              parsed.tracks?.audio &&
              !parsed.tracks?.video &&
              !sawVideoTrackRef.current
            ) {
              void triggerFatalFailover(AUDIO_ONLY_ERROR);
            }
          });

          hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
            if (!active || !hls) return;
            const level = hls.levels?.[data.level];
            if (level?.height && level.height > 0) {
              setResolution(`${level.height}p`);
            }
          });

          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!active) return;

            if (!data.fatal) {
              if (data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR && watchdogArmed) {
                lastErrorAt = Date.now();
                consecutiveStallEvents += 1;
                if (consecutiveStallEvents >= 3) {
                  consecutiveStallEvents = 0;
                  if (!attemptNetworkRecovery()) {
                    void triggerFatalFailover();
                  }
                }
              }
              return;
            }

            lastErrorAt = Date.now();

            const isImmediateFatalDetail =
              data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR ||
              data.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
              data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR ||
              data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR ||
              data.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR ||
              data.details === Hls.ErrorDetails.LEVEL_LOAD_TIMEOUT;

            const httpStatus = typeof data.response?.code === 'number' ? data.response.code : 0;
            const isFatalHttpStatus = FATAL_HTTP_CODES.has(httpStatus);

            if (
              data.type === Hls.ErrorTypes.NETWORK_ERROR &&
              !isImmediateFatalDetail &&
              !isFatalHttpStatus &&
              attemptNetworkRecovery()
            ) {
              return;
            }

            if (
              data.type === Hls.ErrorTypes.MEDIA_ERROR &&
              mediaRecoveryCount < MAX_MEDIA_RECOVERIES &&
              hls
            ) {
              mediaRecoveryCount += 1;
              hls.recoverMediaError();
              return;
            }

            void triggerFatalFailover();
          });

          hls.loadSource(streamUrl);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.addEventListener('error', handleNativeError);
          video.src = streamUrl;
          video.play().catch(() => {
            // Autoplay may be blocked by browser policy.
          });
        } else {
          setStatus('error');
          setErrorMsg(
            'เบราว์เซอร์นี้ไม่รองรับการเล่นสตรีม HLS โดยตรง กรุณาดาวน์โหลด .m3u เปิดใน VLC'
          );
        }
      } catch {
        if (!active) return;
        setStatus('error');
        setErrorMsg(DEFAULT_PLAYBACK_ERROR);
      }
    };

    void setupPlayer();

    return () => {
      active = false;
      clearWatchdogs();
      video.removeEventListener('playing', handlePlaying);
      video.removeEventListener('timeupdate', handleTimeUpdate);
      video.removeEventListener('canplay', handleCanPlay);
      video.removeEventListener('loadedmetadata', updateResolutionFromVideo);
      video.removeEventListener('resize', updateResolutionFromVideo);
      video.removeEventListener('error', handleNativeError);

      if (hls) {
        hls.destroy();
        hls = null;
      }

      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // Ignore teardown errors on detached media element.
      }
    };
  }, [playKey, streamUrl, videoEl]);

  const handleCopyUrl = () => {
    if (!target?.streamUrl) return;
    const text = target.streamUrl;

    const markCopied = () => {
      setCopyError(false);
      setCopied(true);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    };

    const markCopyFailed = () => {
      setCopied(false);
      setCopyError(true);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopyError(false), 2000);
    };

    const fallbackCopy = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      try {
        ta.select();
        const ok = document.execCommand('copy');
        if (ok) {
          markCopied();
        } else {
          markCopyFailed();
        }
      } catch {
        markCopyFailed();
      } finally {
        if (ta.parentNode) ta.parentNode.removeChild(ta);
      }
    };

    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(markCopied).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  };

  const handleSwitchNextBackup = async () => {
    if (!onSwitchNextBackup || !target?.channelKey || switchingBackup) return;
    setSwitchingBackup(true);
    try {
      await onSwitchNextBackup(target.channelKey);
    } finally {
      setSwitchingBackup(false);
    }
  };

  const handleSelectBackup = async (cidIndex: number) => {
    if (!onSelectBackup || !target?.channelKey || switchingBackup) return;
    setSwitchingBackup(true);
    try {
      await onSelectBackup(target.channelKey, cidIndex);
    } finally {
      setSwitchingBackup(false);
    }
  };

  const handleRetry = () => {
    setStatus('loading');
    setResolution(null);
    setErrorMsg('');
    setRetryNonce(n => n + 1);
  };

  // Ensure activeCidIndex is always visible in the switcher strip even if index >= 8
  const indexedBackups = backups.map((opt, idx) => ({ opt, displayNum: idx + 1 }));
  let visibleBackups = indexedBackups.slice(0, 8);
  if (typeof target?.activeCidIndex === 'number') {
    const activePos = indexedBackups.findIndex(item => item.opt.cidIndex === target.activeCidIndex);
    if (activePos >= 8) {
      visibleBackups = [...indexedBackups.slice(0, 7), indexedBackups[activePos]];
    }
  }

  return (
    <Dialog open={Boolean(target)} onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-w-4xl">
        <DialogHeader className="shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle
              className="min-w-0 flex-1 truncate py-0.5 leading-normal"
              title={target?.title}
            >
              {target?.title || 'สตรีมสด HLS'}
            </DialogTitle>

            <div className="flex shrink-0 items-center gap-1.5">
              <Badge variant="outline" className="font-mono text-[11px]">
                HLS
              </Badge>

              {status === 'loading' && (
                <Badge variant="secondary" className="text-xs">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>กำลังเชื่อมต่อ...</span>
                </Badge>
              )}

              {status === 'ready' && (
                <Badge variant="secondary" className="text-xs">
                  <span>พร้อมเล่น</span>
                </Badge>
              )}

              {status === 'playing' && (
                <Badge variant="live" className="text-xs">
                  <span className="h-1.5 w-1.5 rounded-full bg-red-400" />
                  <span className="font-mono">
                    {resolution ? `LIVE · ${resolution}` : 'LIVE'}
                  </span>
                </Badge>
              )}

              {status === 'error' && (
                <Badge variant="dead" className="text-xs">
                  <span>เล่นไม่สำเร็จ</span>
                </Badge>
              )}
            </div>
          </div>
          <DialogDescription className="sr-only">
            ตัวเล่นสตรีมสด HLS ภายในเบราว์เซอร์สำหรับช่อง {target?.title || ''}
          </DialogDescription>
        </DialogHeader>

        {/* Video Viewport */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {status === 'error' && target ? (
            <div className="flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-md border border-border bg-black/90 p-5 text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded-md border border-red-500/30 bg-red-500/10 text-red-400">
                <AlertCircle className="h-5 w-5" />
              </div>
              <p className="max-w-md text-sm font-medium leading-relaxed text-foreground">
                {errorMsg || DEFAULT_PLAYBACK_ERROR}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {hasAlternateBackups && onSwitchNextBackup && target.channelKey && (
                  <Button
                    type="button"
                    variant="contrast"
                    size="sm"
                    onClick={() => void handleSwitchNextBackup()}
                    disabled={switchingBackup}
                  >
                    {switchingBackup ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <SkipForward className="h-3.5 w-3.5" />
                    )}
                    <span>{switchingBackup ? 'กำลังสลับ...' : 'สลับสำรองถัดไป'}</span>
                  </Button>
                )}
                <Button type="button" variant="outline" size="sm" onClick={handleRetry}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>ลองใหม่</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => onDownloadM3U(target.title, target.streamUrl)}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{isNativeAndroid() ? 'เปิดใน VLC' : 'ดาวน์โหลด .m3u เปิดใน VLC'}</span>
                </Button>
              </div>
            </div>
          ) : (
            <div className="relative overflow-hidden rounded-md border border-border bg-black">
              <video
                ref={attachVideoRef}
                controls
                playsInline
                autoPlay
                className="aspect-video max-h-[55vh] w-full bg-black"
              />

              {status === 'loading' && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55 px-4 text-center">
                  <Loader2 className="h-6 w-6 animate-spin text-zinc-200" />
                  <span className="text-xs font-medium leading-normal text-zinc-200">
                    กำลังเชื่อมต่อสตรีม...
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Quick Backup Stream Switcher Strip (shown when channel has 2+ streams) */}
          {hasAlternateBackups && target?.channelKey && onSelectBackup && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-background px-3 py-2">
              <span className="mr-1 text-xs font-medium text-muted-foreground">
                สลับลิงก์สำรอง ({backups.length}):
              </span>
              {visibleBackups.map(({ opt, displayNum }) => {
                const isActive = opt.cidIndex === target.activeCidIndex;
                return (
                  <button
                    key={`${opt.cidIndex}-${opt.protocol}`}
                    type="button"
                    disabled={switchingBackup}
                    onClick={() => void handleSelectBackup(opt.cidIndex)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
                      isActive
                        ? 'border-primary/60 bg-primary/15 text-foreground'
                        : opt.rating === 'dead'
                          ? 'border-border/60 bg-card text-muted-foreground/60 hover:bg-accent hover:text-foreground'
                          : 'border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground'
                    )}
                    title={opt.label}
                  >
                    <span>#{displayNum}</span>
                    <span>{opt.protocol === 'hls' ? 'HLS' : 'ACE'}</span>
                    {opt.regionTags?.[0] && <span className="text-blue-300">{opt.regionTags[0]}</span>}
                    {opt.qualityTags?.[0] && <span>{opt.qualityTags[0]}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer: Stream URL + Utility Actions */}
        {target && (
          <div className="flex shrink-0 flex-col gap-3 border-t border-border px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div
              className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
              title={target.streamUrl}
            >
              {target.streamUrl}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {hasAlternateBackups && onSwitchNextBackup && target.channelKey && status !== 'error' && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleSwitchNextBackup()}
                  disabled={switchingBackup}
                >
                  {switchingBackup ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <SkipForward className="h-3.5 w-3.5" />
                  )}
                  <span>{switchingBackup ? 'กำลังสลับ...' : 'สลับสำรองถัดไป'}</span>
                </Button>
              )}

              <Button type="button" variant="outline" size="sm" onClick={handleCopyUrl}>
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : copyError ? (
                  <AlertCircle className="h-3.5 w-3.5 text-red-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copied ? 'คัดลอกแล้ว' : copyError ? 'คัดลอกไม่สำเร็จ' : 'คัดลอก URL'}</span>
              </Button>

              {isSafeHttpUrl && (
                <Button variant="outline" size="sm" asChild>
                  <a
                    href={target.streamUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={cn('inline-flex items-center gap-2')}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>เปิดลิงก์ต้นทาง</span>
                  </a>
                </Button>
              )}

              {status !== 'error' && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onDownloadM3U(target.title, target.streamUrl)}
                >
                  <Tv className="h-3.5 w-3.5" />
                  <span>{isNativeAndroid() ? 'เปิดใน VLC' : 'เปิดใน VLC (.m3u)'}</span>
                </Button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
