/* ── Unified M3U Playlist Builder & Download Helper ── */

import type { Channel, Settings, StreamID } from '../types';

export function isHLSStream(sid: StreamID): boolean {
  return sid.protocol === 'hls' || (!sid.cid && Boolean(sid.streamUrl));
}

export function isInfohashStream(sid: StreamID): boolean {
  if (sid.streamKind) return sid.streamKind === 'infohash';
  return sid.sources.some(s => s.includes('acestream-api'));
}

export function buildStreamUrl(sid: StreamID, settings: Pick<Settings, 'engineHost' | 'enginePort'>): string {
  if (isHLSStream(sid)) {
    return sid.streamUrl || '';
  }
  const param = isInfohashStream(sid) ? 'infohash' : 'id';
  return `http://${settings.engineHost}:${settings.enginePort}/ace/getstream?${param}=${sid.cid}`;
}

export function buildSingleChannelM3U(
  channelName: string,
  sid: StreamID,
  settings: Pick<Settings, 'engineHost' | 'enginePort'>
): string {
  const url = buildStreamUrl(sid, settings);
  if (!url) return '';
  return `#EXTM3U\n#EXTINF:-1,${channelName}\n${url}\n`;
}

export function buildSmoothM3U(
  channels: Record<string, Channel>,
  settings: Pick<Settings, 'engineHost' | 'enginePort'>
): string {
  let m3u = '#EXTM3U\n';
  for (const ch of Object.values(channels)) {
    const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
    if (!primary || primary.lastProbe?.rating !== 'smooth') continue;
    const url = buildStreamUrl(primary, settings);
    if (!url) continue;
    m3u += `#EXTINF:-1,${ch.canonicalName}\n${url}\n`;
  }
  return m3u;
}

export function downloadM3U(content: string, filename: string): void {
  if (!content) return;
  const blob = new Blob([content], { type: 'audio/mpegurl' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
