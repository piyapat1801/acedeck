/* ── HlsPlayerDialog — Inline HLS Live Stream Player (hls.js + shadcn/ui) ── */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Hls from 'hls.js';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RotateCcw,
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

export interface HlsPlayerTarget {
  title: string;
  streamUrl: string;
}

export interface HlsPlayerDialogProps {
  target: HlsPlayerTarget | null;
  onClose: () => void;
  onDownloadM3U: (title: string, streamUrl: string) => void;
}

type PlayerStatus = 'loading' | 'playing' | 'error';

const DEFAULT_PLAYBACK_ERROR =
  'ไม่สามารถเล่นสตรีมนี้ในเบราว์เซอร์ได้ (ต้นทางอาจติด CORS หรือออฟไลน์)';

export const HlsPlayerDialog: React.FC<HlsPlayerDialogProps> = ({
  target,
  onClose,
  onDownloadM3U,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [status, setStatus] = useState<PlayerStatus>('loading');
  const [resolution, setResolution] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [retryNonce, setRetryNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>();

  const attachVideoRef = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    setVideoEl(node);
  }, []);

  useEffect(() => {
    return () => {
      clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setCopied(false);
    setRetryNonce(0);
  }, [target?.streamUrl]);

  useEffect(() => {
    if (!target || !videoEl) return;

    const video = videoEl;
    const streamUrl = target.streamUrl;
    let hls: Hls | null = null;
    let mediaRecoveryAttempted = false;
    let disposed = false;

    setStatus('loading');
    setResolution(null);
    setErrorMsg('');

    const updateResolutionFromVideo = () => {
      if (disposed) return;
      if (video.videoHeight > 0) {
        setResolution(`${video.videoHeight}p`);
      }
    };

    const handlePlaying = () => {
      if (disposed) return;
      setStatus('playing');
      updateResolutionFromVideo();
    };

    const handleCanPlay = () => {
      if (disposed) return;
      updateResolutionFromVideo();
      setStatus(prev => (prev === 'loading' ? 'playing' : prev));
    };

    const handleNativeError = () => {
      if (disposed) return;
      setStatus('error');
      setErrorMsg(DEFAULT_PLAYBACK_ERROR);
    };

    video.addEventListener('playing', handlePlaying);
    video.addEventListener('canplay', handleCanPlay);
    video.addEventListener('loadedmetadata', updateResolutionFromVideo);
    video.addEventListener('resize', updateResolutionFromVideo);

    if (Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
      });

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        if (disposed) return;
        const firstLevel = data.levels?.[hls?.currentLevel ?? 0] ?? data.levels?.[0];
        if (firstLevel?.height && firstLevel.height > 0) {
          setResolution(`${firstLevel.height}p`);
        }
        video.play().catch(() => {
          // Autoplay may be blocked by browser policy; user can start via native controls.
        });
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        if (disposed || !hls) return;
        const level = hls.levels?.[data.level];
        if (level?.height && level.height > 0) {
          setResolution(`${level.height}p`);
        }
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (disposed || !data.fatal) return;

        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRecoveryAttempted && hls) {
          mediaRecoveryAttempted = true;
          hls.recoverMediaError();
          return;
        }

        if (hls) {
          hls.destroy();
          hls = null;
        }
        setStatus('error');
        setErrorMsg(DEFAULT_PLAYBACK_ERROR);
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
      setErrorMsg('เบราว์เซอร์นี้ไม่รองรับการเล่นสตรีม HLS โดยตรง กรุณาดาวน์โหลด .m3u เปิดใน VLC');
    }

    return () => {
      disposed = true;
      video.removeEventListener('playing', handlePlaying);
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
  }, [target, retryNonce, videoEl]);

  const handleCopyUrl = () => {
    if (!target?.streamUrl) return;
    const text = target.streamUrl;

    const markCopied = () => {
      setCopied(true);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    };

    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(markCopied)
        .catch(() => {
          try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            markCopied();
          } catch {
            // Clipboard unavailable.
          }
        });
    }
  };

  const handleRetry = () => {
    setRetryNonce(n => n + 1);
  };

  return (
    <Dialog open={Boolean(target)} onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle
              className="min-w-0 flex-1 truncate py-0.5 leading-normal"
              title={target?.title}
            >
              {target?.title || 'สตรีมสด HLS'}
            </DialogTitle>

            <div className="flex shrink-0 items-center gap-1.5">
              <Badge variant="outline" className="font-mono text-xs">
                HLS
              </Badge>

              {status === 'loading' && (
                <Badge variant="secondary" className="text-xs">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>กำลังเชื่อมต่อ...</span>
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
        <div className="px-5 py-4">
          <div className="relative overflow-hidden rounded-md border border-border bg-black">
            <video
              ref={attachVideoRef}
              controls
              playsInline
              autoPlay
              className="aspect-video w-full bg-black"
            />

            {status === 'loading' && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55 px-4 text-center">
                <Loader2 className="h-6 w-6 animate-spin text-zinc-200" />
                <span className="text-xs font-medium leading-normal text-zinc-200">
                  กำลังเชื่อมต่อสตรีม...
                </span>
              </div>
            )}

            {status === 'error' && target && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-zinc-950/90 p-6 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-md border border-red-500/30 bg-red-500/10 text-red-400">
                  <AlertCircle className="h-5 w-5" />
                </div>
                <p className="max-w-md text-sm font-medium leading-relaxed text-foreground">
                  {errorMsg || DEFAULT_PLAYBACK_ERROR}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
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
                    <span>ดาวน์โหลด .m3u เปิดใน VLC</span>
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer: Stream URL + Utility Actions */}
        {target && (
          <div className="flex flex-col gap-3 border-t border-border px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div
              className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
              title={target.streamUrl}
            >
              {target.streamUrl}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={handleCopyUrl}>
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copied ? 'คัดลอกแล้ว' : 'คัดลอก URL'}</span>
              </Button>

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

              {status !== 'error' && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onDownloadM3U(target.title, target.streamUrl)}
                >
                  <Tv className="h-3.5 w-3.5" />
                  <span>เปิดใน VLC (.m3u)</span>
                </Button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
