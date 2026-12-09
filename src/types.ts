/* ── AceDeck Core Type Definitions ── */

import { curateChannel } from '../shared/channel-rules.mjs';

export interface TelemetryResult {
  score: number;
  rating: 'smooth' | 'unstable' | 'dead' | 'untested';
  startupMs: number | null;
  avgSpeedKbps: number;
  peakSpeedKbps: number;
  minSpeedKbps?: number;
  peers: number;
  rebufferCount: number;
  finalStatus: string;
  testedAt: string;
  segmentChecked?: boolean;
  resolvedAs?: 'content_id' | 'infohash';
  isMock?: boolean;
}

export type CurationTier = 'S' | 'A' | 'B' | 'junk';
export type CurationFilterMode = 'curated' | 'sports' | 'all';

export interface StreamID {
  cid: string;
  streamUrl?: string | null;        // HLS streams use this instead of cid
  protocol?: 'acestream' | 'hls';   // defaults to 'acestream' for legacy entries
  streamKind?: 'content_id' | 'infohash';
  availability?: number;
  bitrateKbps?: number;
  originalName: string;
  qualityTags: string[];
  regionTags?: string[];
  tags?: string[];
  sources: string[];
  isPrimary: boolean;
  isPinned: boolean;
  lastSeenAt?: string;
  failCount?: number;
  lastProbe: TelemetryResult | null;
}

export interface Channel {
  canonicalName: string;
  category: CategoryKey;
  favorite: boolean;
  manualCategory: CategoryKey | null;
  tier?: CurationTier;
  curationScore?: number;
  logoUrl?: string;
  bannerUrl?: string;
  ids: StreamID[];
}

export type CategoryKey =
  | 'all'
  | 'favorites'
  | 'football'
  | 'bein'
  | 'combat'
  | 'f1'
  | 'sports'
  | 'thai'
  | 'movies'
  | 'docs_news'
  | 'international';

export const CATEGORIES: { key: CategoryKey; label: string }[] = [
  { key: 'all', label: 'ทั้งหมด' },
  { key: 'favorites', label: 'รายการโปรด' },
  { key: 'football', label: 'ฟุตบอล' },
  { key: 'bein', label: 'beIN SPORTS' },
  { key: 'combat', label: 'มวย / Combat' },
  { key: 'f1', label: 'F1 & มอเตอร์สปอร์ต' },
  { key: 'sports', label: 'กีฬาอื่นๆ' },
  { key: 'thai', label: 'ช่องไทย' },
  { key: 'movies', label: 'หนัง & บันเทิง' },
  { key: 'docs_news', label: 'สารคดี & ข่าว' },
  { key: 'international', label: 'ต่างประเทศ' },
];

export interface Source {
  id: string;
  name: string;
  type: 'm3u' | 'json' | 'html' | 'search' | 'acestream-api';
  url: string;
  enabled: boolean;
  lastSyncStatus: 'ok' | 'timeout' | 'error' | null;
  lastSyncAt: string | null;
  extractedCount: number;
  lastSyncError?: string | null;    // exact failure reason (e.g. "HTTP 403 Cloudflare")
  mirrorUrls?: string[];            // fallback URLs for html sources
  keywords?: string[];              // multi-keyword batching for acestream-api
}

export type ScheduleLeague =
  | 'EPL'
  | 'UCL'
  | 'LaLiga'
  | 'Bundesliga'
  | 'SerieA'
  | 'UEL'
  | 'UFC'
  | 'F1'
  | 'NBA'
  | 'NFL'
  | 'Tennis'
  | 'Golf';

export interface ScheduleEvent {
  id: string;
  title: string;
  competition: string;
  league?: ScheduleLeague;
  startTime: string;
  endTime: string | null;
  status?: 'live' | 'upcoming' | 'finished';
  scoreText?: string;
  clockText?: string;
  broadcastHints?: string[];
  linkedChannels: string[];
  confirmedChannels?: string[];
  channelMatchQuality?: 'manual' | 'confirmed' | 'suggested';
  manualLinks?: boolean;
  source: 'manual' | 'epg' | 'paste';
  origin?: 'auto' | 'manual';
}

export type PreferredPlayer = 'auto' | 'aceplayer' | 'vlc';

export interface Settings {
  engineHost: string;
  enginePort: number;
  probeDurationSec: number;
  autoPromote: boolean;
  preferredPlayer?: PreferredPlayer;
  vlcNetworkCachingMs?: number;
  autoSyncIntervalHours?: number;
}

export interface AppStore {
  storeVersion?: number;
  settings: Settings;
  sources: Source[];
  channels: Record<string, Channel>;
  schedule: ScheduleEvent[];
  lastScheduleSyncAt?: string | null;
  hiddenChannels?: Record<string, string>;
}

export interface EngineStatus {
  online: boolean;
  version: string | null;
  platform?: string | null;
  host: string;
  port: number;
}

export interface ProbeResult {
  cid: string;
  telemetry: TelemetryResult;
}

export interface SyncAllResponse {
  results: {
    sourceId: string;
    status: 'ok' | 'timeout' | 'error';
    extractedCount: number;
    error?: string;
  }[];
  channels: Record<string, Channel>;
  schedule?: ScheduleEvent[];
  sources?: Source[];
}

export interface DiscoverItem {
  cid: string;
  streamUrl?: string | null;
  protocol: 'acestream' | 'hls';
  streamKind?: 'content_id' | 'infohash';
  name: string;
  originalName?: string;
  canonicalName: string;
  qualityTags?: string[];
  regionTags?: string[];
  category: CategoryKey;
  tier: CurationTier;
  curationScore: number;
  availability?: number | null;
  bitrateKbps?: number | null;
  logoUrl?: string;
  inLibrary: boolean;
  channelKey?: string;
  origin?: 'live' | 'library';
  sourceName?: string;
}

export interface DiscoverSourceSummary {
  name: string;
  status: 'ok' | 'error' | 'skipped';
  count: number;
  error?: string;
}

export interface DiscoverResponse {
  query: string;
  results: DiscoverItem[];
  sources?: DiscoverSourceSummary[];
  liveError?: string | null;
}

/* ── Demo Data Generator ── */

export function generateDemoData(): { channels: Record<string, Channel>; schedule: ScheduleEvent[] } {
  const mockProbe = (score: number): TelemetryResult => {
    const rating = score >= 70 ? 'smooth' : score >= 30 ? 'unstable' : 'dead';
    return {
      score, rating,
      startupMs: score > 50 ? 1200 + Math.floor((100 - score) * 40) : null,
      avgSpeedKbps: Math.floor(score * 9),
      peakSpeedKbps: Math.floor(score * 14),
      peers: Math.max(0, Math.floor(score / 2.5)),
      rebufferCount: score >= 70 ? 0 : score >= 40 ? 1 : 3,
      finalStatus: score >= 40 ? 'dl' : score >= 20 ? 'prebuf' : 'error',
      testedAt: new Date().toISOString(),
      isMock: true,
    };
  };

  const ch = (
    key: string, name: string, cat: CategoryKey,
    ids: { cid: string; oname: string; tags: string[]; score: number }[]
  ): [string, Channel] => {
    const channel: Channel = {
      canonicalName: name, category: cat, favorite: false, manualCategory: null,
      ids: ids.map((x, i) => ({
        cid: x.cid,
        originalName: x.oname,
        qualityTags: x.tags,
        sources: ['demo'],
        isPrimary: i === 0,
        isPinned: false,
        lastProbe: mockProbe(x.score),
      })),
    };
    const { tier, curationScore } = curateChannel(channel);
    channel.tier = tier;
    channel.curationScore = curationScore;
    return [key, channel];
  };

  const channels: Record<string, Channel> = Object.fromEntries([
    ch('sky-sports-premier', 'Sky Sports Premier League', 'football', [
      { cid: 'aa'.repeat(20), oname: 'Sky Sports Premier League HD', tags: ['HD'], score: 88 },
      { cid: 'ab'.repeat(20), oname: 'Sky Sports PL Backup', tags: [], score: 55 },
    ]),
    ch('sky-sports-main', 'Sky Sports Main Event', 'football', [
      { cid: 'ac'.repeat(20), oname: 'Sky Sports Main Event HD', tags: ['HD'], score: 92 },
    ]),
    ch('tnt-sports-1', 'TNT Sports 1', 'football', [
      { cid: 'ad'.repeat(20), oname: 'TNT Sports 1 HD', tags: ['HD', '50fps'], score: 78 },
      { cid: 'ae'.repeat(20), oname: 'TNT Sports 1 SD', tags: ['SD'], score: 35 },
      { cid: 'af'.repeat(20), oname: 'TNT Sports 1 Backup', tags: [], score: 12 },
    ]),
    ch('bein-sports-1', 'beIN SPORTS 1', 'bein', [
      { cid: 'ba'.repeat(20), oname: 'beIN SPORTS 1 HD', tags: ['HD'], score: 85 },
      { cid: 'bb'.repeat(20), oname: 'beIN SPORTS 1 FHD 50fps', tags: ['FHD', '50fps'], score: 72 },
      { cid: 'bc'.repeat(20), oname: 'beIN 1 Backup', tags: [], score: 20 },
    ]),
    ch('bein-sports-2', 'beIN SPORTS 2', 'bein', [
      { cid: 'bd'.repeat(20), oname: 'beIN SPORTS 2 HD', tags: ['HD'], score: 80 },
    ]),
    ch('bein-sports-3', 'beIN SPORTS 3', 'bein', [
      { cid: 'be'.repeat(20), oname: 'beIN SPORTS 3 HD', tags: ['HD'], score: 65 },
    ]),
    ch('bein-max', 'beIN SPORTS MAX', 'bein', [
      { cid: 'bf'.repeat(20), oname: 'beIN MAX HD', tags: ['HD'], score: 45 },
    ]),
    ch('sky-sports-f1', 'Sky Sports F1', 'f1', [
      { cid: 'ca'.repeat(20), oname: 'Sky Sports F1 HD', tags: ['HD'], score: 90 },
      { cid: 'cb'.repeat(20), oname: 'Sky F1 Backup', tags: [], score: 48 },
    ]),
    ch('f1-tv', 'F1 TV Pro', 'f1', [
      { cid: 'cc'.repeat(20), oname: 'F1 TV Pro', tags: ['FHD'], score: 76 },
    ]),
    ch('monomax', 'Monomax', 'thai', [
      { cid: 'da'.repeat(20), oname: 'Monomax HD', tags: ['HD'], score: 82 },
    ]),
    ch('true-premier', 'True Premier Football', 'thai', [
      { cid: 'db'.repeat(20), oname: 'True Premier Football HD', tags: ['HD'], score: 70 },
      { cid: 'dc'.repeat(20), oname: 'True Premier Backup', tags: [], score: 25 },
    ]),
    ch('pptv-hd', 'PPTV HD 36', 'thai', [
      { cid: 'dd'.repeat(20), oname: 'PPTV HD 36', tags: ['HD'], score: 68 },
    ]),
    ch('thairath-tv', 'Thairath TV', 'thai', [
      { cid: 'de'.repeat(20), oname: 'Thairath TV 32', tags: [], score: 58 },
    ]),
    ch('espn', 'ESPN', 'sports', [
      { cid: 'ea'.repeat(20), oname: 'ESPN HD', tags: ['HD'], score: 74 },
    ]),
    ch('fox-sports', 'Fox Sports', 'sports', [
      { cid: 'eb'.repeat(20), oname: 'Fox Sports 1 HD', tags: ['HD'], score: 60 },
    ]),
    ch('eurosport', 'Eurosport', 'sports', [
      { cid: 'ec'.repeat(20), oname: 'Eurosport 1 HD', tags: ['HD'], score: 52 },
    ]),
    ch('ufc-fight-night', 'UFC Fight Night', 'combat', [
      { cid: 'fa'.repeat(20), oname: 'UFC Fight Night HD', tags: ['HD'], score: 86 },
    ]),
    ch('one-friday-fights', 'ONE Friday Fights', 'combat', [
      { cid: 'fb'.repeat(20), oname: 'ONE Friday Fights FHD', tags: ['FHD'], score: 84 },
    ]),
    ch('hbo-hd', 'HBO HD', 'movies', [
      { cid: 'fc'.repeat(20), oname: 'HBO HD', tags: ['HD'], score: 80 },
    ]),
    ch('discovery-channel', 'Discovery Channel', 'docs_news', [
      { cid: 'fd'.repeat(20), oname: 'Discovery Channel HD', tags: ['HD'], score: 77 },
    ]),
  ]);

  const now = new Date();
  const today = (h: number, m: number) => {
    const d = new Date(now); d.setHours(h, m, 0, 0); return d.toISOString();
  };
  const tomorrow = (h: number, m: number) => {
    const d = new Date(now); d.setDate(d.getDate() + 1); d.setHours(h, m, 0, 0); return d.toISOString();
  };

  const schedule: ScheduleEvent[] = [
    { id: 'ev1', title: 'Arsenal vs Chelsea', competition: 'Premier League', startTime: today(21, 0), endTime: today(23, 0), linkedChannels: ['sky-sports-premier', 'bein-sports-1', 'monomax'], source: 'manual' },
    { id: 'ev2', title: 'F1 Grand Prix — Abu Dhabi', competition: 'Formula 1', startTime: today(23, 0), endTime: tomorrow(1, 30), linkedChannels: ['sky-sports-f1', 'f1-tv', 'bein-sports-2'], source: 'manual', origin: 'manual' },
    { id: 'ev3', title: 'Liverpool vs Man United', competition: 'Premier League', startTime: tomorrow(0, 30), endTime: tomorrow(2, 30), linkedChannels: ['sky-sports-main', 'tnt-sports-1', 'true-premier'], source: 'manual' },
    { id: 'ev4', title: 'Barcelona vs Real Madrid', competition: 'La Liga', startTime: tomorrow(2, 0), endTime: tomorrow(4, 0), linkedChannels: ['bein-sports-1', 'bein-sports-3'], source: 'manual' },
    { id: 'ev5', title: 'แมนซิตี้ vs ท็อตแนม', competition: 'Premier League', startTime: tomorrow(19, 0), endTime: tomorrow(21, 0), linkedChannels: ['monomax', 'true-premier', 'bein-sports-1'], source: 'manual' },
  ];

  return { channels, schedule };
}
