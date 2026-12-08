/* ── Unified M3U Playlist Builder & Download Helper (with VLC Network Caching) ── */

import type { Channel, Settings, StreamID } from '../types';

const HTTP_URL_NO_WS_RE = /^https?:\/\/\S+$/i;

function sanitizeM3UTitle(title: string): string {
  return String(title || '').replace(/[\r\n]+/g, ' ').trim() || 'AceDeck Stream';
}

function sanitizeM3UUrl(url: string): string {
  const raw = String(url || '').trim();
  if (!raw || /[\r\n\s]/.test(raw)) return '';
  return HTTP_URL_NO_WS_RE.test(raw) ? raw : '';
}

export function isHLSStream(sid: StreamID): boolean {
  return sid.protocol === 'hls' || (!sid.cid && Boolean(sid.streamUrl));
}

export function isInfohashStream(sid: StreamID): boolean {
  if (sid.streamKind) return sid.streamKind === 'infohash';
  return sid.sources.some(s => s.includes('acestream-api'));
}

export function buildStreamUrl(sid: StreamID, settings: Pick<Settings, 'engineHost' | 'enginePort'>): string {
  if (isHLSStream(sid)) {
    return sanitizeM3UUrl(sid.streamUrl || '');
  }
  const cid = String(sid.cid || '').trim();
  if (!cid || /[\r\n\s]/.test(cid)) return '';
  const rawHost = String(settings.engineHost || '127.0.0.1').trim().replace(/^\[|\]$/g, '');
  const hostPart = rawHost.includes(':') ? `[${rawHost}]` : rawHost;
  const param = isInfohashStream(sid) ? 'infohash' : 'id';
  return sanitizeM3UUrl(`http://${hostPart}:${settings.enginePort}/ace/getstream?${param}=${cid}`);
}

function getVlcCachingOptLine(settings: Partial<Pick<Settings, 'vlcNetworkCachingMs'>>): string {
  const raw = settings?.vlcNetworkCachingMs;
  const ms = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(500, Math.min(30000, Math.round(raw))) : 5000;
  return `#EXTVLCOPT:network-caching=${ms}`;
}

export function buildSingleChannelM3U(
  channelName: string,
  sid: StreamID,
  settings: Pick<Settings, 'engineHost' | 'enginePort'> & Partial<Pick<Settings, 'vlcNetworkCachingMs'>>
): string {
  const url = buildStreamUrl(sid, settings);
  if (!url) return '';
  const safeName = sanitizeM3UTitle(channelName);
  return `#EXTM3U\n#EXTINF:-1,${safeName}\n${getVlcCachingOptLine(settings)}\n${url}\n`;
}

export function buildSmoothM3U(
  channels: Record<string, Channel>,
  settings: Pick<Settings, 'engineHost' | 'enginePort'> & Partial<Pick<Settings, 'vlcNetworkCachingMs'>>
): string {
  const vlcOpt = getVlcCachingOptLine(settings);
  let m3u = '#EXTM3U\n';
  for (const ch of Object.values(channels)) {
    const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
    if (!primary || primary.lastProbe?.rating !== 'smooth') continue;
    const url = buildStreamUrl(primary, settings);
    if (!url) continue;
    const safeName = sanitizeM3UTitle(ch.canonicalName);
    m3u += `#EXTINF:-1,${safeName}\n${vlcOpt}\n${url}\n`;
  }
  return m3u;
}

export function downloadM3U(content: string, filename: string): void {
  if (!content) return;
  const blob = new Blob([content], { type: 'audio/mpegurl' });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}
