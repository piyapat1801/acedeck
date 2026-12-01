// ── AceDeck Live Sports Schedule Fetcher & Smart Channel Auto-Linker ──

import { fetchWithTimeout } from './fetch-polyfill.mjs';
import { curateChannel } from '../shared/channel-rules.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FEED_TIMEOUT_MS = 10_000;

function formatESPNDate(d) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function getDateRange() {
  const now = new Date();
  const start = new Date(now.getTime() - 24 * 3600 * 1000);
  const end = new Date(now.getTime() + 7 * 24 * 3600 * 1000);
  return `${formatESPNDate(start)}-${formatESPNDate(end)}`;
}

function safeEndTime(startTime, durationHours) {
  const ms = new Date(startTime).getTime();
  if (Number.isNaN(ms)) return null;
  return new Date(ms + durationHours * 3600 * 1000).toISOString();
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ESPN_FEEDS = [
  { league: 'EPL',    label: 'Premier League',        path: 'soccer/eng.1' },
  { league: 'UCL',    label: 'UEFA Champions League', path: 'soccer/uefa.champions' },
  { league: 'LaLiga', label: 'La Liga',               path: 'soccer/esp.1' },
  { league: 'F1',     label: 'Formula 1',             path: 'racing/f1' },
  { league: 'NFL',    label: 'NFL',                   path: 'football/nfl' },
  { league: 'NBA',    label: 'NBA',                   path: 'basketball/nba' },
];

const LEAGUE_NETWORKS = {
  EPL: [
    'Sky Sports Premier League', 'Sky Sports Main Event', 'TNT Sports', 'BT Sport',
    'USA Network', 'beIN SPORTS', 'Setanta', 'Monomax', 'True Premier Football', 'DAZN',
  ],
  UCL: [
    'TNT Sports', 'beIN SPORTS', 'Movistar Liga de Campeones', 'DAZN', 'CBS Sports', 'BT Sport',
  ],
  LaLiga: [
    'Movistar LaLiga', 'DAZN LaLiga', 'beIN SPORTS', 'ESPN',
  ],
  F1: [
    'Sky Sports F1', 'Movistar F1', 'DAZN F1', 'beIN SPORTS', 'F1 TV', 'ServusTV', 'SRF', 'Eurosport',
  ],
  NFL: [
    'Sky Sports Main Event', 'Sky Sports NFL', 'NFL Network', 'NBC', 'ESPN', 'CBS Sports', 'Fox Sports',
  ],
  NBA: [
    'ESPN', 'TNT Sports', 'NBA TV', 'Sky Sports', 'beIN SPORTS',
  ],
};

export async function fetchAllSchedules(channels = {}) {
  const range = getDateRange();

  const tasks = ESPN_FEEDS.map(feed => fetchESPNFeed(feed, range));
  const settled = await Promise.allSettled(tasks);

  const feedResults = [];
  let events = [];
  let f1Count = 0;

  for (let i = 0; i < settled.length; i++) {
    const feed = ESPN_FEEDS[i];
    const s = settled[i];
    if (s.status === 'fulfilled') {
      feedResults.push({
        league: feed.league,
        status: s.value.status,
        count: s.value.events.length,
        error: s.value.error,
      });
      if (feed.league === 'F1') f1Count = s.value.events.length;
      events.push(...s.value.events);
    } else {
      feedResults.push({
        league: feed.league,
        status: 'error',
        count: 0,
        error: String(s.reason),
      });
    }
  }

  if (f1Count === 0) {
    try {
      const f1Fallback = await fetchJolpiF1Fallback();
      if (f1Fallback.length > 0) {
        events.push(...f1Fallback);
        const f1Res = feedResults.find(r => r.league === 'F1');
        if (f1Res) {
          f1Res.status = 'ok';
          f1Res.count = f1Fallback.length;
          f1Res.error = undefined;
        }
      }
    } catch {
      // Ignore fallback error
    }
  }

  events = linkEventsToChannels(events, channels);
  events.sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());

  return { events, feedResults };
}

async function fetchESPNFeed(feed, range) {
  const baseUrl = `https://site.api.espn.com/apis/site/v2/sports/${feed.path}/scoreboard`;
  const urlsToTry = [`${baseUrl}?dates=${range}`, baseUrl];

  let res = null;
  let lastErr = null;

  for (const url of urlsToTry) {
    try {
      const r = await fetchWithTimeout(
        url,
        { headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' } },
        FEED_TIMEOUT_MS
      );
      res = r;
      if (r.ok) break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!res || !res.ok) {
    if (lastErr) {
      const isTimeout = lastErr?.name === 'AbortError' || lastErr?.name === 'TimeoutError';
      return {
        status: isTimeout ? 'timeout' : 'error',
        events: [],
        error: isTimeout ? 'Timeout (10s)' : String(lastErr?.message || lastErr),
      };
    }
    return { status: 'error', events: [], error: `HTTP ${res?.status || 'error'}` };
  }

  try {
    const data = await res.json();
    const rawEvents = Array.isArray(data?.events) ? data.events : [];
    const parsed = [];

    for (const ev of rawEvents) {
      if (feed.league === 'F1') {
        parsed.push(...parseF1Event(ev, feed));
      } else {
        const item = parseTeamEvent(ev, feed);
        if (item) parsed.push(item);
      }
    }

    return { status: 'ok', events: parsed };
  } catch (err) {
    return { status: 'error', events: [], error: String(err?.message || err) };
  }
}

function mapESPNStatus(statusObj) {
  const state = statusObj?.type?.state || '';
  if (state === 'in') return 'live';
  if (state === 'post') return 'finished';
  return 'upcoming';
}

function extractBroadcastHints(comp) {
  const hints = new Set();
  if (Array.isArray(comp?.broadcasts)) {
    for (const b of comp.broadcasts) {
      if (Array.isArray(b?.names)) {
        for (const n of b.names) if (n) hints.add(String(n).trim());
      }
    }
  }
  if (Array.isArray(comp?.geoBroadcasts)) {
    for (const gb of comp.geoBroadcasts) {
      const n = gb?.media?.shortName || gb?.media?.name;
      if (n) hints.add(String(n).trim());
    }
  }
  return Array.from(hints);
}

function parseTeamEvent(ev, feed) {
  const comp = ev?.competitions?.[0];
  if (!comp) return null;

  const competitors = comp.competitors || [];
  const home = competitors.find(c => c.homeAway === 'home') || competitors[0];
  const away = competitors.find(c => c.homeAway === 'away') || competitors[1];

  const homeName = home?.team?.shortDisplayName || home?.team?.displayName || '';
  const awayName = away?.team?.shortDisplayName || away?.team?.displayName || '';
  const homeAbbr = home?.team?.abbreviation || homeName;
  const awayAbbr = away?.team?.abbreviation || awayName;

  const title = (homeName && awayName)
    ? `${homeName} vs ${awayName}`
    : (ev.name || ev.shortName || 'Match');

  const statusObj = comp.status || ev.status;
  const status = mapESPNStatus(statusObj);

  let scoreText = '';
  if (status !== 'upcoming' && home?.score !== undefined && away?.score !== undefined) {
    scoreText = `${homeAbbr} ${home.score} - ${away.score} ${awayAbbr}`;
  }

  const clockText = status === 'live'
    ? (statusObj?.type?.shortDetail || statusObj?.displayClock || 'LIVE')
    : status === 'finished'
    ? (statusObj?.type?.shortDetail || 'FT')
    : '';

  const startTime = ev.date || comp.date || new Date().toISOString();
  const durationHours = feed.league === 'NFL' ? 3.5 : feed.league === 'NBA' ? 2.5 : 2.2;
  const endTime = safeEndTime(startTime, durationHours);

  return {
    id: `auto-${feed.league.toLowerCase()}-${ev.id}`,
    title,
    competition: feed.label,
    league: feed.league,
    startTime,
    endTime,
    status,
    scoreText: scoreText || undefined,
    clockText: clockText || undefined,
    broadcastHints: extractBroadcastHints(comp),
    linkedChannels: [],
    source: 'epg',
    origin: 'auto',
  };
}

function parseF1Event(ev) {
  const gpName = ev.shortName || ev.name || 'Formula 1 Grand Prix';
  const comps = Array.isArray(ev?.competitions) ? ev.competitions : [];
  if (comps.length === 0) {
    const startTime = ev.date || new Date().toISOString();
    return [{
      id: `auto-f1-${ev.id}`,
      title: gpName,
      competition: 'Formula 1',
      league: 'F1',
      startTime,
      endTime: safeEndTime(startTime, 2),
      status: mapESPNStatus(ev.status),
      clockText: ev.status?.type?.shortDetail || undefined,
      broadcastHints: [],
      linkedChannels: [],
      source: 'epg',
      origin: 'auto',
    }];
  }

  const items = [];
  for (const comp of comps) {
    const sessName = comp?.type?.text || comp?.type?.abbreviation || 'Session';
    const startTime = comp.date || ev.date || new Date().toISOString();
    const statusObj = comp.status || ev.status;
    const status = mapESPNStatus(statusObj);

    items.push({
      id: `auto-f1-${ev.id}-${comp.id || sessName.toLowerCase().replace(/\W+/g, '')}`,
      title: `${gpName} — ${sessName}`,
      competition: 'Formula 1',
      league: 'F1',
      startTime,
      endTime: safeEndTime(startTime, 2),
      status,
      clockText: status !== 'upcoming' ? (statusObj?.type?.shortDetail || '') : undefined,
      broadcastHints: extractBroadcastHints(comp),
      linkedChannels: [],
      source: 'epg',
      origin: 'auto',
    });
  }
  return items;
}

async function fetchJolpiF1Fallback() {
  const res = await fetchWithTimeout(
    'https://api.jolpi.ca/ergast/f1/current.json',
    { headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' } },
    FEED_TIMEOUT_MS
  );
  if (!res.ok) return [];
  const data = await res.json();
  const races = data?.MRData?.RaceTable?.Races || [];
  const now = Date.now();
  const minMs = now - 24 * 3600 * 1000;
  const maxMs = now + 10 * 24 * 3600 * 1000;

  const out = [];
  for (const race of races) {
    const sessions = [
      { key: 'FirstPractice',  label: 'Practice 1' },
      { key: 'SecondPractice', label: 'Practice 2' },
      { key: 'ThirdPractice',  label: 'Practice 3' },
      { key: 'SprintQualifying', label: 'Sprint Qualifying' },
      { key: 'Sprint',         label: 'Sprint' },
      { key: 'Qualifying',     label: 'Qualifying' },
      { key: 'Race',           label: 'Race', date: race.date, time: race.time },
    ];

    for (const s of sessions) {
      const obj = s.key === 'Race' ? { date: s.date, time: s.time } : race[s.key];
      if (!obj?.date) continue;
      const iso = `${obj.date}T${obj.time || '12:00:00Z'}`;
      const ms = new Date(iso).getTime();
      if (isNaN(ms) || ms < minMs || ms > maxMs) continue;

      const endMs = ms + 2 * 3600 * 1000;
      const status = now >= ms && now <= endMs ? 'live' : now > endMs ? 'finished' : 'upcoming';

      out.push({
        id: `auto-f1-r${race.round}-${s.key.toLowerCase()}`,
        title: `${race.raceName} — ${s.label}`,
        competition: 'Formula 1',
        league: 'F1',
        startTime: new Date(ms).toISOString(),
        endTime: new Date(endMs).toISOString(),
        status,
        broadcastHints: ['Sky Sports F1', 'F1 TV', 'beIN SPORTS'],
        linkedChannels: [],
        source: 'epg',
        origin: 'auto',
      });
    }
  }
  return out;
}

/**
 * Smart Broadcast-to-Channel Auto-Matcher.
 * Links each event to the top 3–4 matching Tier S/A non-dead channels in `channels`.
 */
export function linkEventsToChannels(events, channels) {
  const eligible = [];
  for (const [key, ch] of Object.entries(channels || {})) {
    const { tier, curationScore } = ch.tier && typeof ch.curationScore === 'number'
      ? { tier: ch.tier, curationScore: ch.curationScore }
      : curateChannel(ch);

    if (tier === 'junk') continue;
    const primary = ch.ids?.find(i => i.isPrimary) || ch.ids?.[0];
    const rating = primary?.lastProbe?.rating;
    if (rating === 'dead') continue;

    const healthRank = rating === 'smooth' ? 3 : (!rating || rating === 'untested') ? 2 : 1;
    const tierRank = tier === 'S' ? 3 : tier === 'A' ? 2 : 1;

    eligible.push({
      key,
      nameLower: (ch.canonicalName || '').toLowerCase(),
      tierRank,
      healthRank,
      curationScore,
    });
  }

  eligible.sort((a, b) =>
    (b.tierRank - a.tierRank) ||
    (b.healthRank - a.healthRank) ||
    (b.curationScore - a.curationScore)
  );

  return events.map(ev => {
    // Preserve manually linked channels on manual/paste events (supports legacy events without `origin`)
    const isManual = ev.origin === 'manual' || ev.source === 'manual' || ev.source === 'paste';
    if (isManual && Array.isArray(ev.linkedChannels) && ev.linkedChannels.length > 0) {
      return ev;
    }

    const searchTerms = [
      ...(ev.broadcastHints || []),
      ...(LEAGUE_NETWORKS[ev.league] || []),
    ];

    const matchedKeys = [];
    const seen = new Set();

    for (const rawTerm of searchTerms) {
      if (matchedKeys.length >= 4) break;
      const term = rawTerm.toLowerCase().replace(/\s+/g, ' ').trim();
      if (term.length < 2) continue;

      const shortRe = term.length <= 4 ? new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i') : null;

      const match = eligible.find(ch => {
        if (seen.has(ch.key)) return false;
        if (shortRe) return shortRe.test(ch.nameLower);
        if (ch.nameLower.includes(term)) return true;
        const words = term.split(' ').filter(w => w.length >= 2);
        return words.length >= 2 && words.every(w => ch.nameLower.includes(w));
      });

      if (match) {
        seen.add(match.key);
        matchedKeys.push(match.key);
      }
    }

    return {
      ...ev,
      linkedChannels: matchedKeys,
    };
  });
}
