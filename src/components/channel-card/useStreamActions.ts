/* ── Shared Playback & Clipboard Hook for Channel Streams ── */

import { useState, useEffect, useRef } from 'react';
import type { StreamID, Settings } from '@/types';
import { buildSingleChannelM3U, buildStreamUrl, downloadM3U, isHLSStream, isInfohashStream } from '@/utils/m3u';
import { playInEngine } from '@/api/acedeckApi';
import { AceDeckPlayer, isNativeAndroid } from '@/native/platform';

export function useStreamActions(
  channelName: string,
  sid: StreamID,
  settings: Settings,
  engineOnline: boolean,
  onNotify?: (message: string, tone?: 'info' | 'error') => void,
  onPlayHls?: (title: string, streamUrl: string) => void,
  onPlayAceOverride?: () => Promise<boolean | void> | void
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
    if (!copyValue) {
      onNotify?.('ไม่มีลิงก์หรือ ID ให้คัดลอก', 'error');
      return;
    }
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
        if (ok) {
          finish();
        } else {
          onNotify?.('ไม่สามารถคัดลอกอัตโนมัติได้', 'error');
        }
      } catch {
        onNotify?.('ไม่สามารถคัดลอกอัตโนมัติได้', 'error');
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
    if (!sid.cid && !sid.streamUrl) {
      onNotify?.('ไม่พบลิงก์สตรีมสำหรับเปิดใน VLC', 'error');
      return;
    }
    if (isNativeAndroid()) {
      const streamUrl = buildStreamUrl(sid, settings);
      if (!streamUrl) {
        onNotify?.('ไม่พบลิงก์สตรีมสำหรับเปิดใน VLC', 'error');
        return;
      }
      if (!isHLS && !engineOnline) {
        onNotify?.('กรุณาเปิดแอป Ace Stream Engine ไว้เบื้องหลังก่อนเปิดใน VLC', 'error');
        return;
      }
      void AceDeckPlayer.openExternalPlayer({
        url: streamUrl,
        title: sid.originalName || channelName,
        mimeType: isHLS ? 'application/x-mpegURL' : 'video/*',
        preferredPlayer: 'vlc',
      })
        .then(res => {
          if (res.ok) {
            onNotify?.(`กำลังเปิด ${channelName} ใน ${res.launched || 'VLC'}`, 'info');
          } else {
            onNotify?.(res.error || 'ไม่พบแอป VLC บนแท็บเล็ต', 'error');
          }
        })
        .catch(() => {
          onNotify?.('ไม่สามารถเปิดแอป VLC ได้', 'error');
        });
      return;
    }
    const m3u = buildSingleChannelM3U(sid.originalName || channelName, sid, settings);
    if (!m3u) {
      onNotify?.('ไม่พบลิงก์สตรีมสำหรับดาวน์โหลด .m3u', 'error');
      return;
    }
    const safeName =
      (sid.originalName || channelName)
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'stream';
    downloadM3U(m3u, `${safeName}${isHLS ? '_hls' : ''}.m3u`);
    onNotify?.(`ดาวน์โหลดไฟล์ .m3u สำหรับ ${channelName} แล้ว`, 'info');
  };

  const playStream = async () => {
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
    if (isHLS) {
      if (!sid.streamUrl) {
        onNotify?.('ไม่พบลิงก์สตรีม HLS ที่ถูกต้อง', 'error');
        return;
      }
      if (onPlayHls) {
        onPlayHls(channelName, sid.streamUrl);
      } else if (/^https?:\/\//i.test(sid.streamUrl)) {
        window.open(sid.streamUrl, '_blank', 'noopener,noreferrer');
        onNotify?.(`กำลังเปิดช่อง ${channelName}`, 'info');
      } else {
        onNotify?.('ไม่พบลิงก์สตรีม HLS ที่ถูกต้อง', 'error');
      }
      return;
    }
    if (!sid.cid) {
      onNotify?.('ไม่พบ Content ID ที่ถูกต้องสำหรับช่องนี้', 'error');
      return;
    }
    if (engineOnline) {
      setLaunching(true);
      try {
        const data = await playInEngine(
          sid.cid,
          isInfohash ? 'infohash' : 'content_id',
          settings.preferredPlayer,
          channelName
        );
        setLaunching(false);
        if (data?.ok) {
          const playerNote = data.player ? ` ใน ${data.player}` : '';
          const metaNote =
            typeof data.peers === 'number' && data.peers > 0 ? ` (${data.peers} peers)` : '';
          onNotify?.(`กำลังเปิดช่อง ${channelName}${playerNote}${metaNote}`, 'info');
          return;
        }
        if (data?.dead) {
          setPlayErr('ออฟไลน์');
          onNotify?.(`ช่อง ${channelName} ออฟไลน์หรือไม่มี peer อยู่ในขณะนี้`, 'error');
          clearTimeout(errTimerRef.current);
          errTimerRef.current = setTimeout(() => setPlayErr(null), 3500);
          return;
        }
        onNotify?.(
          data?.error
            ? `ไม่สามารถเปิดช่อง ${channelName} ผ่าน Engine ได้ (${data.error})`
            : `ไม่สามารถเปิดช่อง ${channelName} ผ่าน Engine ได้`,
          'error'
        );
        return;
      } catch {
        setLaunching(false);
        onNotify?.('เชื่อมต่อ Ace Stream Engine ไม่สำเร็จ', 'error');
        return;
      }
    }
    if (isNativeAndroid()) {
      if (settings.preferredPlayer === 'aceplayer') {
        const res = await AceDeckPlayer.openAceStream({ cid: sid.cid }).catch(() => ({
          ok: false,
          error: 'ไม่สามารถเรียกแอป Ace Stream ได้',
        }));
        if (res.ok) {
          onNotify?.(`กำลังเปิดช่อง ${channelName} ใน Ace Stream`, 'info');
        } else {
          onNotify?.(res.error || 'กรุณาติดตั้งและเปิดแอป Ace Stream บนแท็บเล็ต', 'error');
        }
        return;
      }
      onNotify?.(
        'Ace Stream Engine ออฟไลน์ — แตะปุ่ม "Engine ออฟไลน์" มุมซ้ายล่าง หรือตั้ง Host เป็น IP ของ PC เพื่อเล่นผ่าน VLC โดยไม่ติด Pro',
        'error'
      );
      return;
    }
    if (isInfohash) {
      downloadVlcPlaylist();
    } else if (/^[a-fA-F0-9]{40}$/.test((sid.cid || '').trim())) {
      window.open(`acestream://${sid.cid.trim()}`, '_blank', 'noopener,noreferrer');
      onNotify?.(`กำลังเปิดช่อง ${channelName} (acestream://)`, 'info');
    } else {
      onNotify?.(`Content ID ของช่อง ${channelName} ไม่ถูกต้อง`, 'error');
    }
  };

  return { isHLS, copied, launching, playErr, copyId, downloadVlcPlaylist, playStream };
}
