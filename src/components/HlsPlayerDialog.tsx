/* ── HlsPlayerDialog — Inline HLS Live Stream Player (Smoothed Buffer + Stall/Audio-Only Guard + Quality/Live-Edge + Backup Switcher) ── */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import type HlsType from 'hls.js';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Play,
  Radio,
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
  onFatalError?: (channelKey: string, cidIndex: number, streamUrl?: string) => Promise<boolean> | boolean;
  onPlaybackHealthy?: (channelKey: string, cidIndex: number, streamUrl?: string) => void;
}

interface QualityLevelOption {
  index: number;
  label: string;
}

type PlayerStatus = 'loading' | 'ready' | 'playing' | 'error';

const DEFAULT_PLAYBACK_ERROR =
  'ไม่สามารถเล่นสตรีมนี้ในเบราว์เซอร์ได้ (ต้นทางอาจออฟไลน์ ถูกบล็อกภูมิภาค หรือรูปแบบไม่รองรับ)';
const AUDIO_ONLY_ERROR = 'สตรีมนี้มีแต่เสียง ไม่มีภาพ (Audio-only)';

const MAX_NETWORK_RECOVERIES = 2;
const NETWORK_RECOVERY_WINDOW_MS = 25000;
const HEALTHY_RESET_MS = 20000;
const INITIAL_STARTUP_TIMEOUT_MS = 14000;
const STALL_TIMEOUT_MS = 11000;
const AUDIO_ONLY_GRACE_MS = 5000;
const LIVE_BEHIND_THRESHOLD_SEC = 8;
const MAX_MEDIA_RECOVERIES = 2;
const FATAL_HTTP_CODES = new Set([401, 403, 410, 451]);

function computeBufferAheadSec(video: HTMLVideoElement): number | null {
  try {
    const ranges = video.buffered;
    if (!ranges || ranges.length === 0) return null;
    const t = video.currentTime;
    for (let i = 0; i < ranges.length; i++) {
      const start = ranges.start(i);
      const end = ranges.end(i);
      if (t >= start - 0.5 && t <= end + 0.5) {
        return Math.max(0, end - t);
      }
    }
    const lastEnd = ranges.end(ranges.length - 1);
    return lastEnd > t ? lastEnd - t : 0;
  } catch {
    return null;
  }
}

function buildQualityOptions(hls: HlsType): QualityLevelOption[] {
  const levels = hls.levels || [];
  if (levels.length <= 1) return [];
  return levels
    .map((lvl, index) => {
      const height = lvl.height && lvl.height > 0 ? `${lvl.height}p` : '';
      const kbps = lvl.bitrate && lvl.bitrate > 0 ? `${Math.round(lvl.bitrate / 1000)}k` : '';
      const label = height && kbps ? `${height} (${kbps})` : height || kbps || `L${index + 1}`;
      return { index, label, height: lvl.height || 0, bitrate: lvl.bitrate || 0 };
    })
    .sort((a, b) => b.height - a.height || b.bitrate - a.bitrate)
    .map(({ index, label }) => ({ index, label }));
}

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
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [qualityLevels, setQualityLevels] = useState<QualityLevelOption[]>([]);
  const [selectedLevel, setSelectedLevel] = useState<number>(-1);
  const [bufferAheadSec, setBufferAheadSec] = useState<number | null>(null);
  const [liveBehindSec, setLiveBehindSec] = useState<number>(0);

  const hlsInstanceRef = useRef<HlsType | null>(null);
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
    setAutoplayBlocked(false);
    setQualityLevels([]);
    setSelectedLevel(-1);
    setBufferAheadSec(null);
    setLiveBehindSec(0);
  }, [streamUrl]);

  useEffect(() => {
    if (!playKey || !streamUrl || !videoEl) return;

    const video = videoEl;
    let hls: HlsType | null = null;
    let usingNativeHls = false;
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
    let startupWatchdogTimer: ReturnType<typeof setTimeout> | undefined;
    let stallWatchdogTimer: ReturnType<typeof setInterval> | undefined;
    let telemetryTimer: ReturnType<typeof setInterval> | undefined;

    networkRecoveryTimesRef.current = [];
    sawVideoTrackRef.current = false;
    healthyReportedRef.current = false;
    hlsInstanceRef.current = null;
    setStatus('loading');
    setResolution(null);
    setErrorMsg('');
    setAutoplayBlocked(false);
    setQualityLevels([]);
    setSelectedLevel(-1);
    setBufferAheadSec(null);
    setLiveBehindSec(0);

    const clearWatchdogs = () => {
      if (audioCheckTimer) {
        clearTimeout(audioCheckTimer);
        audioCheckTimer = undefined;
      }
      if (startupWatchdogTimer) {
        clearTimeout(startupWatchdogTimer);
        startupWatchdogTimer = undefined;
      }
      if (stallWatchdogTimer) {
        clearInterval(stallWatchdogTimer);
        stallWatchdogTimer = undefined;
      }
      if (telemetryTimer) {
        clearInterval(telemetryTimer);
        telemetryTimer = undefined;
      }
    };

    const reportPlaybackHealthyIfVideo = () => {
      if (!active || video.videoWidth <= 0) return;
      sawVideoTrackRef.current = true;
      if (healthyReportedRef.current) return;
      const curTarget = targetRef.current;
      if (curTarget?.channelKey && typeof curTarget.activeCidIndex === 'number') {
        healthyReportedRef.current = true;
        onPlaybackHealthyRef.current?.(
          curTarget.channelKey,
          curTarget.activeCidIndex,
          curTarget.streamUrl
        );
      }
    };

    const updateResolutionFromVideo = () => {
      if (!active) return;
      if (video.videoHeight > 0) {
        setResolution(`${video.videoHeight}p`);
      }
      reportPlaybackHealthyIfVideo();
    };

    const tryAutoPlay = () => {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise
          .then(() => {
            if (active) setAutoplayBlocked(false);
          })
          .catch(() => {
            if (!active) return;
            if (video.paused) {
              setAutoplayBlocked(true);
              setStatus(prev => (prev === 'loading' ? 'ready' : prev));
            }
          });
      }
    };

    const triggerFatalFailover = async (customErrorMsg?: string) => {
      if (failoverTriggered || !active) return;
      failoverTriggered = true;
      clearWatchdogs();

      if (hls) {
        hls.destroy();
        hls = null;
        hlsInstanceRef.current = null;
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
          curTarget.activeCidIndex,
          curTarget.streamUrl
        );
        if (switched) return;
      }

      if (!active) return;
      setAutoplayBlocked(false);
      setStatus('error');
      setErrorMsg(customErrorMsg || DEFAULT_PLAYBACK_ERROR);
    };

    const attemptNetworkRecovery = (): boolean => {
      if ((!hls && !usingNativeHls) || !active) return false;
      const now = Date.now();
      networkRecoveryTimesRef.current = networkRecoveryTimesRef.current.filter(
        ts => now - ts < NETWORK_RECOVERY_WINDOW_MS
      );
      if (networkRecoveryTimesRef.current.length >= MAX_NETWORK_RECOVERIES) {
        return false;
      }
      networkRecoveryTimesRef.current.push(now);
      lastErrorAt = now;
      if (hls) {
        // Jump to live edge (-1) instead of retrying the same expired 404 segment repeatedly
        hls.startLoad(-1);
      } else if (usingNativeHls) {
        try {
          video.src = streamUrl;
          video.load();
          tryAutoPlay();
        } catch {
          return false;
        }
      }
      return true;
    };

    const armWatchdogIfStarted = () => {
      if (!active || watchdogArmed || !hasPlayed || video.currentTime <= 0) return;
      watchdogArmed = true;
      lastObservedTime = video.currentTime;
      lastProgressAt = Date.now();

      stallWatchdogTimer = setInterval(() => {
        if (!active || (!hls && !usingNativeHls)) return;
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
      if (startupWatchdogTimer) {
        clearTimeout(startupWatchdogTimer);
        startupWatchdogTimer = undefined;
      }
      setAutoplayBlocked(false);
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
        }, AUDIO_ONLY_GRACE_MS);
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
        setAutoplayBlocked(false);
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

    // Initial startup watchdog: catches silent hangs where manifest/first segment never completes
    startupWatchdogTimer = setTimeout(() => {
      startupWatchdogTimer = undefined;
      if (!active || hasPlayed || failoverTriggered) return;
      if (video.paused && video.readyState >= 2) {
        // Ready to play, only blocked by autoplay policy — do not mark as failed
        setAutoplayBlocked(true);
        setStatus('ready');
        return;
      }
      if (!attemptNetworkRecovery()) {
        void triggerFatalFailover();
      } else {
        // Give one final grace window after recovery before escalating to failover
        startupWatchdogTimer = setTimeout(() => {
          startupWatchdogTimer = undefined;
          if (!active || hasPlayed || failoverTriggered) return;
          if (video.paused && video.readyState >= 2) return;
          void triggerFatalFailover();
        }, STALL_TIMEOUT_MS);
      }
    }, INITIAL_STARTUP_TIMEOUT_MS);

    // 1s buffer & live-edge telemetry sampler
    telemetryTimer = setInterval(() => {
      if (!active) return;
      const ahead = computeBufferAheadSec(video);
      setBufferAheadSec(ahead);
      if (hls) {
        const livePos = hls.liveSyncPosition;
        if (typeof livePos === 'number' && Number.isFinite(livePos) && livePos > 0) {
          setLiveBehindSec(Math.max(0, livePos - video.currentTime));
        } else if (typeof hls.latency === 'number' && Number.isFinite(hls.latency)) {
          setLiveBehindSec(Math.max(0, hls.latency));
        } else {
          setLiveBehindSec(0);
        }
      } else if (usingNativeHls && !Number.isFinite(video.duration) && video.seekable && video.seekable.length > 0) {
        const liveEnd = video.seekable.end(video.seekable.length - 1);
        setLiveBehindSec(Number.isFinite(liveEnd) ? Math.max(0, liveEnd - video.currentTime) : 0);
      } else {
        setLiveBehindSec(0);
      }
    }, 1000);

    const setupPlayer = async () => {
      try {
        const { default: Hls } = await import('hls.js');
        if (!active) return;

        if (Hls.isSupported()) {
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
          hlsInstanceRef.current = hls;

          hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
            if (!active || !hls) return;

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

            setQualityLevels(buildQualityOptions(hls));
            setSelectedLevel(hls.autoLevelEnabled ? -1 : hls.currentLevel);

            const firstLevel = data.levels?.[hls.currentLevel >= 0 ? hls.currentLevel : 0] ?? data.levels?.[0];
            if (firstLevel?.height && firstLevel.height > 0) {
              setResolution(`${firstLevel.height}p`);
            }
            tryAutoPlay();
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
              if (mediaRecoveryCount === 2) {
                hls.swapAudioCodec();
              }
              hls.recoverMediaError();
              return;
            }

            void triggerFatalFailover();
          });

          hls.loadSource(streamUrl);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          usingNativeHls = true;
          video.addEventListener('error', handleNativeError);
          video.src = streamUrl;
          tryAutoPlay();
        } else {
          clearWatchdogs();
          setStatus('error');
          setErrorMsg(
            'เบราว์เซอร์นี้ไม่รองรับการเล่นสตรีม HLS โดยตรง กรุณาดาวน์โหลด .m3u เปิดใน VLC'
          );
        }
      } catch {
        if (!active) return;
        clearWatchdogs();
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
      hlsInstanceRef.current = null;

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

  const handleSwitchNextBackup = useCallback(async () => {
    if (!onSwitchNextBackup || !target?.channelKey || switchingBackup) return;
    setSwitchingBackup(true);
    try {
      await onSwitchNextBackup(target.channelKey);
    } finally {
      setSwitchingBackup(false);
    }
  }, [onSwitchNextBackup, switchingBackup, target?.channelKey]);

  const handleSelectBackup = useCallback(async (cidIndex: number) => {
    if (!onSelectBackup || !target?.channelKey || switchingBackup) return;
    setSwitchingBackup(true);
    try {
      await onSelectBackup(target.channelKey, cidIndex);
    } finally {
      setSwitchingBackup(false);
    }
  }, [onSelectBackup, switchingBackup, target?.channelKey]);

  const handleRetry = useCallback(() => {
    setStatus('loading');
    setResolution(null);
    setErrorMsg('');
    setAutoplayBlocked(false);
    setRetryNonce(n => n + 1);
  }, []);

  const handleManualPlay = useCallback(() => {
    if (!videoEl) return;
    videoEl
      .play()
      .then(() => setAutoplayBlocked(false))
      .catch(() => {});
  }, [videoEl]);

  const handleQualityChange = useCallback((nextLevel: number) => {
    setSelectedLevel(nextLevel);
    const hls = hlsInstanceRef.current;
    if (hls) {
      hls.currentLevel = nextLevel;
    }
  }, []);

  const handleCatchUpLive = useCallback(() => {
    if (!videoEl) return;
    const hls = hlsInstanceRef.current;
    if (
      hls &&
      typeof hls.liveSyncPosition === 'number' &&
      Number.isFinite(hls.liveSyncPosition) &&
      hls.liveSyncPosition > 0
    ) {
      videoEl.currentTime = hls.liveSyncPosition;
      setLiveBehindSec(0);
      return;
    }
    if (videoEl.buffered && videoEl.buffered.length > 0) {
      const end = videoEl.buffered.end(videoEl.buffered.length - 1);
      if (Number.isFinite(end) && end > 1) {
        videoEl.currentTime = Math.max(0, end - 1);
        setLiveBehindSec(0);
      }
    }
  }, [videoEl]);

  /* ── Player Keyboard Shortcuts (Space/k, m, f, n, r) ── */
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName?.toUpperCase() || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) {
        return;
      }
      const key = e.key.toLowerCase();
      if ((key === ' ' || key === 'k') && videoEl && status !== 'error') {
        if (key === ' ' && (tag === 'BUTTON' || tag === 'A')) return;
        e.preventDefault();
        if (videoEl.paused) {
          videoEl.play().then(() => setAutoplayBlocked(false)).catch(() => {});
        } else {
          videoEl.pause();
        }
        return;
      }
      if (key === 'm' && videoEl && status !== 'error') {
        e.preventDefault();
        videoEl.muted = !videoEl.muted;
        return;
      }
      if (key === 'f' && videoEl && status !== 'error') {
        e.preventDefault();
        if (document.fullscreenElement) {
          document.exitFullscreen?.().catch(() => {});
        } else {
          videoEl.requestFullscreen?.().catch(() => {});
        }
        return;
      }
      if (key === 'n' && hasAlternateBackups && onSwitchNextBackup && target.channelKey) {
        e.preventDefault();
        void handleSwitchNextBackup();
        return;
      }
      if (key === 'r') {
        e.preventDefault();
        handleRetry();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRetry, handleSwitchNextBackup, hasAlternateBackups, onSwitchNextBackup, status, target, videoEl]);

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

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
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

              {status === 'playing' && bufferAheadSec !== null && (
                <Badge
                  variant="outline"
                  className="hidden font-mono text-[11px] text-muted-foreground sm:inline-flex"
                  title="บัฟเฟอร์วิดีโอที่โหลดล่วงหน้า"
                >
                  Buf {bufferAheadSec.toFixed(1)}s
                </Badge>
              )}

              {status === 'playing' && liveBehindSec >= LIVE_BEHIND_THRESHOLD_SEC && (
                <button
                  type="button"
                  onClick={handleCatchUpLive}
                  className="inline-flex min-h-[26px] items-center gap-1 rounded border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-200 transition-colors hover:bg-red-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title={`ช้ากว่าเวลาสดประมาณ ${Math.round(liveBehindSec)} วินาที — คลิกเพื่อข้ามกลับไปสด`}
                >
                  <Radio className="h-3 w-3" />
                  <span>กลับไปสด</span>
                </button>
              )}

              {status !== 'error' && qualityLevels.length > 1 && (
                <select
                  aria-label="ความละเอียดวิดีโอ"
                  value={selectedLevel}
                  onChange={e => handleQualityChange(Number(e.target.value))}
                  className="h-6 rounded border border-border bg-card px-1.5 font-mono text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value={-1}>Auto</option>
                  {qualityLevels.map(lvl => (
                    <option key={lvl.index} value={lvl.index}>
                      {lvl.label}
                    </option>
                  ))}
                </select>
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

        {/* Persistent Video Viewport with Overlays (Loading / Autoplay-Blocked / Error Recovery) */}
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-5 py-3.5">
          <div className="relative min-h-[230px] overflow-hidden rounded-md border border-border bg-black">
            <video
              ref={attachVideoRef}
              controls={status !== 'error'}
              playsInline
              autoPlay
              className={cn(
                status === 'error'
                  ? 'pointer-events-none absolute inset-0 h-0 w-0 opacity-0'
                  : 'aspect-video max-h-[50vh] w-full bg-black'
              )}
            />

            {status === 'loading' && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55 px-4 text-center">
                <Loader2 className="h-6 w-6 animate-spin text-zinc-200" />
                <span className="text-xs font-medium leading-normal text-zinc-200">
                  กำลังเชื่อมต่อสตรีม...
                </span>
              </div>
            )}

            {autoplayBlocked && status !== 'error' && status !== 'loading' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-black/60 px-4 text-center">
                <Button
                  type="button"
                  variant="contrast"
                  size="sm"
                  onClick={handleManualPlay}
                  className="min-h-[40px] gap-2 px-4"
                >
                  <Play className="h-4 w-4 fill-current" />
                  <span>แตะเพื่อเริ่มเล่น</span>
                </Button>
                <span className="text-xs text-zinc-300">
                  เบราว์เซอร์บล็อกการเล่นอัตโนมัติ — กดปุ่มเพื่อเริ่มเล่นพร้อมเสียง
                </span>
              </div>
            )}

            {status === 'error' && target && (
              <div className="relative z-10 flex min-h-[230px] flex-col items-center justify-center gap-2.5 bg-black/95 p-4 text-center">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-red-500/30 bg-red-500/10 text-red-400">
                  <AlertCircle className="h-5 w-5" />
                </div>
                <p className="max-w-md text-xs font-medium leading-relaxed text-foreground sm:text-sm">
                  {errorMsg || DEFAULT_PLAYBACK_ERROR}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">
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
            )}
          </div>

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
                      'inline-flex min-h-[36px] items-center gap-1 rounded border px-2.5 py-1 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[28px] sm:px-2 sm:py-0.5',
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
          <div className="flex shrink-0 flex-col gap-3 border-t border-border px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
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
