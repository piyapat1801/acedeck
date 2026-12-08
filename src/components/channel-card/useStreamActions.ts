/* ── Shared Playback & Clipboard Hook for Channel Streams ── */

import { useState, useEffect, useRef } from 'react';
import type { StreamID, Settings } from '@/types';
import { buildSingleChannelM3U, downloadM3U, isHLSStream, isInfohashStream } from '@/utils/m3u';
import { playInEngine } from '@/api/acedeckApi';

export function useStreamActions(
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
      const ta = document.createElement('textarea');
      ta.value = copyValue;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      try {
        ta.select();
        const ok = document.execCommand('copy');
        if (ok) finish();
      } catch {
        // Clipboard unavailable.
      } finally {
        if (ta.parentNode) ta.parentNode.removeChild(ta);
      }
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
      const cleanUrl = (sid.streamUrl || '').trim();
      if (cleanUrl) {
        if (onPlayHls) {
          onPlayHls(channelName, cleanUrl);
        } else if (/^https?:\/\/\S+$/i.test(cleanUrl)) {
          window.open(cleanUrl, '_blank', 'noopener,noreferrer');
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
        const data = await playInEngine(sid.cid, isInfohash ? 'infohash' : 'content_id');
        setLaunching(false);
        if (data?.ok) return;
        if (data?.dead) {
          setPlayErr('ออฟไลน์');
          onNotify?.(`ช่อง ${channelName} ออฟไลน์อยู่ในขณะนี้`, 'error');
          clearTimeout(errTimerRef.current);
          errTimerRef.current = setTimeout(() => setPlayErr(null), 3500);
          return;
        }
        if (data && !data.ok && !data.dead) {
          onNotify?.(
            data.error
              ? `ไม่สามารถเปิดช่อง ${channelName} ผ่าน Engine ได้ (${data.error})`
              : `ไม่สามารถเปิดช่อง ${channelName} ผ่าน Engine ได้`,
            'error'
          );
          return;
        }
      } catch {
        setLaunching(false);
      }
    }
    if (isInfohash) {
      downloadVlcPlaylist();
    } else if (/^[a-fA-F0-9]{40}$/.test((sid.cid || '').trim())) {
      window.open(`acestream://${sid.cid.trim()}`, '_blank', 'noopener,noreferrer');
    } else {
      onNotify?.(`Content ID ของช่อง ${channelName} ไม่ถูกต้อง`, 'error');
    }
  };

  return { isHLS, copied, launching, playErr, copyId, downloadVlcPlaylist, playStream };
}
