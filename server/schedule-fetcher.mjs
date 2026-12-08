// ── AceDeck Live Sports Schedule Fetcher & Smart Channel Auto-Linker ──

import {
  safeFetchExternal as defaultSafeFetchExternal,
  releaseResponse as defaultReleaseResponse,
  readResponseJsonWithLimit as defaultReadResponseJsonWithLimit,
} from './fetch-polyfill.mjs';
import { curateChannel } from '../shared/channel-rules.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FEED_TIMEOUT_MS = 10_000;
const MAX_SCHEDULE_BYTES = 5 * 1024 * 1024;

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

function compareStartTime(a, b) {
  const tA = new Date(a?.startTime).getTime();
  const tB = new Date(b?.startTime).getTime();
  const validA = Number.isFinite(tA);
  const validB = Number.isFinite(tB);
  if (validA && validB) return tA - tB;
  if (validA) return -1;
  if (validB) return 1;
  return 0;
}

const SHORT_TERM_REGEX_CACHE = new Map();
function getShortTermRegex(term) {
  let re = SHORT_TERM_REGEX_CACHE.get(term);
  if (!re) {
    re = new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i');
    if (SHORT_TERM_REGEX_CACHE.size < 500) {
      SHORT_TERM_REGEX_CACHE.set(term, re);
    }
  }
  return re;
}

const ESPN_FEEDS = [
  { league: 'EPL',        label: 'Premier League',        path: 'soccer/eng.1' },
  { league: 'UCL',        label: 'UEFA Champions League', path: 'soccer/uefa.champions' },
  { league: 'LaLiga',     label: 'La Liga',               path: 'soccer/esp.1' },
  { league: 'Bundesliga', label: 'Bundesliga',            path: 'soccer/ger.1' },
  { league: 'SerieA',     label: 'Serie A',               path: 'soccer/ita.1' },
  { league: 'UEL',        label: 'UEFA Europa League',    path: 'soccer/uefa.europa' },
  { league: 'UFC',        label: 'UFC / MMA',             path: 'mma/ufc' },
  { league: 'F1',         label: 'Formula 1',             path: 'racing/f1' },
  { league: 'NBA',        label: 'NBA',                   path: 'basketball/nba' },
  { league: 'NFL',        label: 'NFL',                   path: 'football/nfl' },
  { league: 'Tennis',     label: 'ATP Tennis',            path: 'tennis/atp' },
  { league: 'Golf',       label: 'PGA Golf',              path: 'golf/pga' },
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
  Bundesliga: [
    'Sky Sports Football', 'ESPN', 'DAZN', 'beIN SPORTS', 'PPTV', 'Sat.1',
  ],
  SerieA: [
    'TNT Sports', 'CBS Sports', 'beIN SPORTS', 'DAZN', 'Paramount',
  ],
  UEL: [
    'TNT Sports', 'BT Sport', 'beIN SPORTS', 'CBS Sports', 'DAZN',
  ],
  UFC: [
    'UFC', 'TNT Sports', 'BT Sport', 'ESPN', 'DAZN', 'Fox Sports', 'True Sports', 'beIN SPORTS',
  ],
  F1: [
    'Sky Sports F1', 'Movistar F1', 'DAZN F1', 'beIN SPORTS', 'F1 TV', 'ServusTV', 'SRF', 'Eurosport',
  ],
  NFL: [
    'Sky Sports Main Event', 'Sky Sports NFL', 'NFL Network', 'NBC', 'ESPN', 'CBS Sports', 'Fox Sports',
  ],
  NBA: [
    'ESPN', 'TNT Sports', 'NBA TV', 'Sky Sports NBA', 'beIN SPORTS',
  ],
  Tennis: [
    'Tennis Channel', 'Sky Sports Tennis', 'Eurosport', 'beIN SPORTS', 'ESPN',
  ],
  Golf: [
    'Golf Channel', 'Sky Sports Golf', 'CBS Sports', 'NBC', 'ESPN', 'True Sports',
  ],
};

export async function fetchAllSchedules(channels = {}, options = {}) {
  const shouldLink = options.linkChannels !== false;
  const io = {
    safeFetchExternal: options.safeFetchExternal || defaultSafeFetchExternal,
    releaseResponse: options.releaseResponse || defaultReleaseResponse,
    readResponseJsonWithLimit: options.readResponseJsonWithLimit || defaultReadResponseJsonWithLimit,
  };
  const range = getDateRange();

  const tasks = ESPN_FEEDS.map(feed => {
    if (feed.league !== 'F1') {
      return fetchESPNFeed(feed, range, io);
    }
    // Run Jolpi F1 fallback inside the F1 task so it executes concurrently with other feeds
    return fetchESPNFeed(feed, range, io).then(async (f1Res) => {
      if (f1Res.events.length > 0) return f1Res;
      try {
        const f1Fallback = await fetchJolpiF1Fallback(io);
        if (f1Fallback.length > 0) {
          return { status: 'ok', events: f1Fallback, error: undefined };
        }
      } catch {
        // Ignore fallback error and preserve original ESPN status
      }
      return f1Res;
    });
  });
  const settled = await Promise.allSettled(tasks);

  const feedResults = [];
  let events = [];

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

  if (shouldLink) {
    events = linkEventsToChannels(events, channels);
  }
  events.sort(compareStartTime);

  return { events, feedResults };
}

async function fetchESPNFeed(feed, range, io) {
  const espnRoot = (process.env.ACEDECK_ESPN_BASE_URL || 'https://site.api.espn.com/apis/site/v2/sports').replace(/\/+$/, '');
  const baseUrl = `${espnRoot}/${feed.path}/scoreboard`;
  const urlsToTry = [`${baseUrl}?dates=${range}`, baseUrl];

  let res = null;
  let lastErr = null;

  for (const url of urlsToTry) {
    lastErr = null;
    try {
      const r = await io.safeFetchExternal(
        url,
        { headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' } },
        FEED_TIMEOUT_MS
      );
      if (r.ok) {
        res = r;
        break;
      }
      io.releaseResponse(r);
      res = r;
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
    const data = await io.readResponseJsonWithLimit(res, MAX_SCHEDULE_BYTES);
    const rawEvents = Array.isArray(data?.events) ? data.events : [];
    const parsed = [];

    for (const ev of rawEvents) {
      if (feed.league === 'F1') {
        parsed.push(...parseF1Event(ev, feed));
      } else if (feed.league === 'UFC') {
        parsed.push(...parseUFCEvent(ev, feed));
      } else if (feed.league === 'Tennis') {
        parsed.push(...parseTennisEvent(ev, feed));
      } else if (feed.league === 'Golf') {
        parsed.push(...parseGolfEvent(ev, feed));
      } else {
        const item = parseTeamEvent(ev, feed);
        if (item) parsed.push(item);
      }
    }

    const finalEvents = (feed.league === 'Tennis' || feed.league === 'Golf')
      ? capAndPrioritizeEvents(parsed, 8)
      : parsed;

    return { status: 'ok', events: finalEvents };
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
  const hasHomeScore = home?.score !== undefined && home?.score !== null && home?.score !== '';
  const hasAwayScore = away?.score !== undefined && away?.score !== null && away?.score !== '';
  if (status !== 'upcoming' && hasHomeScore && hasAwayScore) {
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
    const status = mapESPNStatus(ev.status);
    return [{
      id: `auto-f1-${ev.id}`,
      title: gpName,
      competition: 'Formula 1',
      league: 'F1',
      startTime,
      endTime: safeEndTime(startTime, 2),
      status,
      clockText: status !== 'upcoming' ? (ev.status?.type?.shortDetail || undefined) : undefined,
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
      clockText: status !== 'upcoming' ? (statusObj?.type?.shortDetail || undefined) : undefined,
      broadcastHints: extractBroadcastHints(comp),
      linkedChannels: [],
      source: 'epg',
      origin: 'auto',
    });
  }
  return items;
}

function getCompetitorName(c) {
  if (!c) return '';
  return String(
    c?.athlete?.shortName ||
    c?.athlete?.displayName ||
    c?.athlete?.fullName ||
    c?.roster?.shortDisplayName ||
    c?.roster?.displayName ||
    c?.team?.shortDisplayName ||
    c?.team?.displayName ||
    ''
  ).trim();
}

function capAndPrioritizeEvents(events, limit = 8) {
  const seen = new Set();
  const deduped = [];
  for (const ev of events) {
    if (!ev || seen.has(ev.id)) continue;
    seen.add(ev.id);
    deduped.push(ev);
  }

  const rank = (s) => (s === 'live' ? 0 : s === 'upcoming' ? 1 : 2);
  deduped.sort((a, b) => {
    const rDiff = rank(a.status) - rank(b.status);
    if (rDiff !== 0) return rDiff;
    const tA = new Date(a.startTime).getTime() || 0;
    const tB = new Date(b.startTime).getTime() || 0;
    return a.status === 'finished' ? (tB - tA) : (tA - tB);
  });

  return deduped.slice(0, limit);
}

function parseUFCEvent(ev, feed) {
  const eventName = ev?.shortName || ev?.name || 'UFC Event';
  const cardPrefix = eventName.split(':')[0].trim() || 'UFC';
  const comps = Array.isArray(ev?.competitions) ? ev.competitions.filter(Boolean) : [];
  const eventHints = extractBroadcastHints(ev);

  if (comps.length === 0) {
    const startTime = ev?.date || new Date().toISOString();
    const status = mapESPNStatus(ev?.status);
    return [{
      id: `auto-ufc-${ev?.id || 'event'}`,
      title: eventName,
      competition: feed.label,
      league: 'UFC',
      startTime,
      endTime: safeEndTime(startTime, 4),
      status,
      clockText: status !== 'upcoming' ? (ev?.status?.type?.shortDetail || undefined) : undefined,
      broadcastHints: eventHints,
      linkedChannels: [],
      source: 'epg',
      origin: 'auto',
    }];
  }

  const lowerEvent = eventName.toLowerCase();
  const matchesMainTitle = (comp) => {
    const names = (comp?.competitors || []).map(getCompetitorName).filter(Boolean);
    return names.some(n => {
      const lastToken = n.split(/\s+/).pop()?.toLowerCase() || '';
      return lastToken.length >= 3 && lowerEvent.includes(lastToken);
    });
  };

  // ESPN MMA usually lists prelims first and Main Event last; detect if reversed
  const firstIsMain = matchesMainTitle(comps[0]) && !matchesMainTitle(comps[comps.length - 1]);
  const ordered = firstIsMain ? comps : [...comps].reverse();

  const selected = [];
  const picked = new Set();
  for (const c of ordered) {
    if (selected.length >= 3) break;
    if (mapESPNStatus(c?.status || ev?.status) === 'live') {
      selected.push(c);
      picked.add(c);
    }
  }
  for (const c of ordered) {
    if (selected.length >= 3) break;
    if (!picked.has(c)) {
      selected.push(c);
      picked.add(c);
    }
  }

  const fallbackHints = extractBroadcastHints(comps[0]);
  const items = [];
  const seenTitles = new Set();

  for (let idx = 0; idx < selected.length; idx++) {
    const comp = selected[idx];
    const competitors = Array.isArray(comp?.competitors) ? comp.competitors : [];
    const f1 = getCompetitorName(competitors[0]);
    const f2 = getCompetitorName(competitors[1]);
    const title = (f1 && f2) ? `${cardPrefix} — ${f1} vs ${f2}` : eventName;

    if (seenTitles.has(title)) continue;
    seenTitles.add(title);

    const statusObj = comp?.status || ev?.status;
    const status = mapESPNStatus(statusObj);
    const startTime = comp?.date || ev?.date || new Date().toISOString();
    const clockText = status === 'live'
      ? (statusObj?.type?.shortDetail || statusObj?.displayClock || 'LIVE')
      : status === 'finished'
      ? (statusObj?.type?.shortDetail || 'Final')
      : '';

    const broadcastHints = Array.from(new Set([
      ...extractBroadcastHints(comp),
      ...fallbackHints,
      ...eventHints,
    ]));

    items.push({
      id: `auto-ufc-${ev?.id || 'event'}-${comp?.id || idx}`,
      title,
      competition: feed.label,
      league: 'UFC',
      startTime,
      endTime: safeEndTime(startTime, 4),
      status,
      clockText: clockText || undefined,
      broadcastHints,
      linkedChannels: [],
      source: 'epg',
      origin: 'auto',
    });
  }

  return items;
}

function parseTennisEvent(ev, feed) {
  const tourneyName = ev?.shortName || ev?.name || 'ATP Tournament';
  const eventHints = extractBroadcastHints(ev);
  const comps = [];

  if (Array.isArray(ev?.groupings)) {
    for (const g of ev.groupings) {
      if (Array.isArray(g?.competitions)) {
        for (const c of g.competitions) {
          if (c) comps.push(c);
        }
      }
    }
  }
  if (Array.isArray(ev?.competitions)) {
    for (const c of ev.competitions) {
      if (c) comps.push(c);
    }
  }

  const makeFallback = () => {
    const startTime = ev?.date || new Date().toISOString();
    const status = mapESPNStatus(ev?.status);
    return [{
      id: `auto-tennis-${ev?.id || 'tourney'}`,
      title: tourneyName,
      competition: feed.label,
      league: 'Tennis',
      startTime,
      endTime: safeEndTime(startTime, 3),
      status,
      clockText: status !== 'upcoming' ? (ev?.status?.type?.shortDetail || undefined) : undefined,
      broadcastHints: eventHints,
      linkedChannels: [],
      source: 'epg',
      origin: 'auto',
    }];
  };

  if (comps.length === 0) return makeFallback();

  const items = [];
  for (let idx = 0; idx < comps.length; idx++) {
    const comp = comps[idx];
    const competitors = Array.isArray(comp?.competitors) ? comp.competitors : [];
    const p1 = getCompetitorName(competitors[0]);
    const p2 = getCompetitorName(competitors[1]);

    const isTbd = (!p1 || /^tbd$/i.test(p1)) && (!p2 || /^tbd$/i.test(p2));
    if (isTbd) continue;

    const roundLabel = comp?.round?.displayName || '';
    const title = (p1 && p2)
      ? `${p1} vs ${p2}`
      : (roundLabel ? `${tourneyName} — ${roundLabel}` : tourneyName);

    const statusObj = comp?.status || ev?.status;
    const status = mapESPNStatus(statusObj);
    const startTime = comp?.date || comp?.startDate || ev?.date || new Date().toISOString();
    const clockText = status === 'live'
      ? (statusObj?.type?.shortDetail || 'LIVE')
      : status === 'finished'
      ? (statusObj?.type?.shortDetail || 'FT')
      : '';

    const broadcastHints = Array.from(new Set([
      ...extractBroadcastHints(comp),
      ...eventHints,
    ]));

    items.push({
      id: `auto-tennis-${ev?.id || 'tourney'}-${comp?.id || idx}`,
      title,
      competition: tourneyName ? `${feed.label} · ${tourneyName}` : feed.label,
      league: 'Tennis',
      startTime,
      endTime: safeEndTime(startTime, 2.5),
      status,
      clockText: clockText || undefined,
      broadcastHints,
      linkedChannels: [],
      source: 'epg',
      origin: 'auto',
    });
  }

  return items.length > 0 ? items : makeFallback();
}

function parseGolfEvent(ev, feed) {
  const tourneyName = ev?.shortName || ev?.name || 'PGA Tour Event';
  const eventHints = extractBroadcastHints(ev);
  const comps = [];

  if (Array.isArray(ev?.competitions)) {
    for (const c of ev.competitions) {
      if (c) comps.push(c);
    }
  }
  if (comps.length === 0 && Array.isArray(ev?.groupings)) {
    for (const g of ev.groupings) {
      if (Array.isArray(g?.competitions)) {
        for (const c of g.competitions) {
          if (c) comps.push(c);
        }
      }
    }
  }

  if (comps.length <= 1) {
    const comp = comps[0];
    const statusObj = comp?.status || ev?.status;
    const status = mapESPNStatus(statusObj);
    const startTime = comp?.date || ev?.date || new Date().toISOString();
    const endTime = (ev?.endDate && !Number.isNaN(new Date(ev.endDate).getTime()))
      ? new Date(ev.endDate).toISOString()
      : safeEndTime(startTime, 6);

    let scoreText = '';
    if (status !== 'upcoming' && Array.isArray(comp?.competitors) && comp.competitors.length > 0) {
      const leader = comp.competitors[0];
      const leaderName = getCompetitorName(leader);
      const leaderScore = leader?.score;
      if (leaderName && leaderScore !== undefined && leaderScore !== null && leaderScore !== '') {
        scoreText = `Leader: ${leaderName} (${leaderScore})`;
      }
    }

    const clockText = status !== 'upcoming'
      ? (statusObj?.type?.shortDetail || (status === 'live' ? 'LIVE' : ''))
      : '';
    const broadcastHints = Array.from(new Set([
      ...extractBroadcastHints(comp),
      ...eventHints,
    ]));

    return [{
      id: `auto-golf-${ev?.id || 'tourney'}`,
      title: tourneyName,
      competition: feed.label,
      league: 'Golf',
      startTime,
      endTime,
      status,
      scoreText: scoreText || undefined,
      clockText: clockText || undefined,
      broadcastHints,
      linkedChannels: [],
      source: 'epg',
      origin: 'auto',
    }];
  }

  const items = [];
  for (let idx = 0; idx < comps.length; idx++) {
    const comp = comps[idx];
    const competitors = Array.isArray(comp?.competitors) ? comp.competitors : [];
    const p1 = competitors.length === 2 ? getCompetitorName(competitors[0]) : '';
    const p2 = competitors.length === 2 ? getCompetitorName(competitors[1]) : '';
    const sessLabel = comp?.type?.text || comp?.round?.displayName || `Round ${idx + 1}`;
    const title = (p1 && p2) ? `${tourneyName} — ${p1} vs ${p2}` : `${tourneyName} — ${sessLabel}`;

    const statusObj = comp?.status || ev?.status;
    const status = mapESPNStatus(statusObj);
    const startTime = comp?.date || ev?.date || new Date().toISOString();
    const clockText = status !== 'upcoming'
      ? (statusObj?.type?.shortDetail || (status === 'live' ? 'LIVE' : ''))
      : '';
    const broadcastHints = Array.from(new Set([
      ...extractBroadcastHints(comp),
      ...eventHints,
    ]));

    items.push({
      id: `auto-golf-${ev?.id || 'tourney'}-${comp?.id || idx}`,
      title,
      competition: feed.label,
      league: 'Golf',
      startTime,
      endTime: safeEndTime(startTime, 5),
      status,
      clockText: clockText || undefined,
      broadcastHints,
      linkedChannels: [],
      source: 'epg',
      origin: 'auto',
    });
  }

  return items;
}

async function fetchJolpiF1Fallback(io) {
  const jolpiUrl = process.env.ACEDECK_JOLPI_F1_URL || 'https://api.jolpi.ca/ergast/f1/current.json';
  const res = await io.safeFetchExternal(
    jolpiUrl,
    { headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' } },
    FEED_TIMEOUT_MS
  );
  if (!res.ok) {
    io.releaseResponse(res);
    return [];
  }
  const data = await io.readResponseJsonWithLimit(res, MAX_SCHEDULE_BYTES);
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
      let timePart = typeof obj.time === 'string' && obj.time.trim() ? obj.time.trim() : '12:00:00Z';
      if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(timePart)) {
        timePart += 'Z';
      }
      const iso = `${obj.date}T${timePart}`;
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
    if (!ch || typeof ch !== 'object' || Array.isArray(ch)) continue;
    const { tier, curationScore } = ch.tier && typeof ch.curationScore === 'number'
      ? { tier: ch.tier, curationScore: ch.curationScore }
      : curateChannel(ch);

    if (tier === 'junk') continue;
    const ids = Array.isArray(ch.ids) ? ch.ids.filter(i => i && typeof i === 'object') : [];
    const primary = ids.find(i => i.isPrimary) || ids[0];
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

  return (Array.isArray(events) ? events : []).filter(ev => ev && typeof ev === 'object').map(ev => {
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

      const shortRe = term.length <= 4 ? getShortTermRegex(term) : null;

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
