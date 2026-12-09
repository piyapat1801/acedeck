// ── AceDeck Live Sports Schedule Fetcher & Smart Channel Auto-Linker ──

import {
  safeFetchExternal as defaultSafeFetchExternal,
  releaseResponse as defaultReleaseResponse,
  readResponseJsonWithLimit as defaultReadResponseJsonWithLimit,
} from './fetch-polyfill.mjs';
import { curateChannel, isEventTitledChannel } from '../shared/channel-rules.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FEED_TIMEOUT_MS = 10_000;
const MAX_SCHEDULE_BYTES = 5 * 1024 * 1024; // 5 MB cap for ESPN/Jolpi JSON feeds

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

const NICHE_SUBBRAND_PATTERNS = [
  'xtra', 'extra', 'deportes', 'max', 'golazo', 'plus', 'bar', '24', 'news', 'hq',
].map(niche => [niche, new RegExp(`\\b${niche}\\b`, 'i')]);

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
    'Sky Sports Premier League', 'Sky Sports Main Event', 'TNT Sports',
    'USA Network', 'beIN SPORTS', 'Setanta', 'Monomax', 'True Premier Football', 'DAZN',
  ],
  UCL: [
    'TNT Sports', 'beIN SPORTS', 'Movistar Liga de Campeones', 'DAZN', 'CBS Sports',
  ],
  LaLiga: [
    'Movistar LaLiga', 'DAZN LaLiga', 'beIN SPORTS', 'ESPN Deportes', 'ESPN',
  ],
  Bundesliga: [
    'Sky Sports Football', 'ESPN', 'DAZN', 'beIN SPORTS', 'PPTV', 'Sat.1',
  ],
  SerieA: [
    'TNT Sports', 'beIN SPORTS', 'DAZN', 'CBS Sports', 'Paramount',
  ],
  UEL: [
    'TNT Sports', 'beIN SPORTS', 'CBS Sports', 'DAZN',
  ],
  UFC: [
    'UFC', 'TNT Sports', 'ESPN', 'DAZN', 'Fox Sports', 'True Sports', 'beIN SPORTS',
  ],
  F1: [
    'Apple TV F1', 'Sky Sports F1', 'DAZN F1', 'F1 TV', 'Movistar F1', 'beIN SPORTS', 'ServusTV', 'SRF', 'Eurosport', 'Apple TV+',
  ],
  NFL: [
    'Sky Sports NFL', 'NFL Network', 'Sky Sports Main Event', 'NBC Sports', 'ESPN', 'CBS Sports', 'Fox Sports',
  ],
  NBA: [
    'NBA TV', 'ESPN', 'Sky Sports NBA', 'beIN SPORTS',
  ],
  Tennis: [
    'Tennis Channel', 'Sky Sports Tennis', 'Eurosport', 'beIN SPORTS', 'ESPN',
  ],
  Golf: [
    'Golf Channel', 'Sky Sports Golf', 'CBS Sports', 'NBC Sports', 'ESPN', 'True Sports',
  ],
};

const FOOTBALL_LEAGUES = new Set(['EPL', 'UCL', 'LaLiga', 'Bundesliga', 'SerieA', 'UEL']);

// Map ESPN's abbreviated broadcast hints to canonical linear channel search terms.
// Streaming-only / regional team-code hints (e.g. "DAZN SAS", "Prime Video", "Fandango")
// return [] unless an exact linear channel exists, avoiding false cross-sport matches.
const BROADCAST_HINT_ALIASES = {
  'usa net': ['USA Network'],
  'usa network': ['USA Network'],
  'golf chnl': ['Golf Channel'],
  'golf channel': ['Golf Channel'],
  'nfl net': ['NFL Network'],
  'nfl network': ['NFL Network'],
  'nba tv': ['NBA TV'],
  'nbatv': ['NBA TV'],
  'fox': ['Fox Sports'],
  'fs1': ['Fox Sports 1'],
  'fs2': ['Fox Sports 2'],
  'nbc': ['NBC Sports'],
  'cbs': ['CBS Sports Network', 'CBS Sports'],
  'cbssn': ['CBS Sports Network'],
  'espn deportes': ['ESPN Deportes'],
  'espn2': ['ESPN 2'],
  'espn 2': ['ESPN 2'],
  'espn': ['ESPN'],
  'tnt sports': ['TNT Sports'],
  'sky sports premier league': ['Sky Sports Premier League'],
  'sky sports main event': ['Sky Sports Main Event'],
  'sky sports f1': ['Sky Sports F1'],
  'sky sports football': ['Sky Sports Football'],
  'sky sports nfl': ['Sky Sports NFL'],
  'sky sports nba': ['Sky Sports NBA'],
  'sky sports tennis': ['Sky Sports Tennis'],
  'sky sports golf': ['Sky Sports Golf'],
  'bein sports': ['beIN SPORTS'],
  'f1 tv': ['F1 TV'],
  'f1tv': ['F1 TV'],
  'f1 tv pro': ['F1 TV'],
  'apple tv f1': ['Apple TV F1', 'Apple TV+'],
  'tennis channel': ['Tennis Channel'],
};

const IGNORED_STREAMING_HINTS = new Set([
  'prime video',
  'amazon prime',
  'amazon prime video',
  'apple tv',
  'apple tv+',
  'fandango',
  'peacock',
  'espn+',
  'espn plus',
  'espn unlimited',
  'paramount+',
  'disney+',
  'hulu',
  'max',
  'youtube',
  'youtube tv',
  'dazn ppv',
]);

// Team shorthand synonyms for exact event-titled channel matching (e.g. "2h30 MAN CITY vs LEEDS UTD")
const TEAM_SYNONYMS = {
  'man utd': ['manchester united', 'man united', 'man utd'],
  'manchester united': ['manchester united', 'man united', 'man utd'],
  'man city': ['manchester city', 'man city'],
  'manchester city': ['manchester city', 'man city'],
  'c palace': ['crystal palace', 'c palace'],
  'crystal palace': ['crystal palace', 'c palace'],
  'spurs': ['tottenham', 'tottenham hotspur', 'spurs'],
  'tottenham': ['tottenham', 'tottenham hotspur', 'spurs'],
  'san antonio': ['san antonio', 'san antonio spurs', 'spurs'],
  'san antonio spurs': ['san antonio', 'san antonio spurs', 'spurs'],
  'wolves': ['wolverhampton', 'wolves'],
  'nottm forest': ['nottingham forest', 'nottm forest', 'nottingham'],
  'nottingham forest': ['nottingham forest', 'nottm forest', 'nottingham'],
  'inter milan': ['inter milan', 'inter'],
  'inter': ['inter milan', 'inter'],
  'ac milan': ['ac milan', 'milan'],
  'psg': ['paris saint-germain', 'paris sg', 'psg'],
  'atletico madrid': ['atletico madrid', 'atletico', 'atl madrid'],
  'athletic bilbao': ['athletic bilbao', 'athletic club', 'bilbao'],
  'gladbach': ['monchengladbach', 'gladbach', 'borussia monchengladbach'],
  'leverkusen': ['bayer leverkusen', 'leverkusen'],
  'dortmund': ['borussia dortmund', 'dortmund', 'bvb'],
  'bayern': ['bayern munich', 'bayern munchen', 'bayern'],
  'bayern munich': ['bayern munich', 'bayern munchen', 'bayern'],
  'rb leipzig': ['rb leipzig', 'leipzig'],
  'real sociedad': ['real sociedad', 'sociedad'],
  'celta vigo': ['celta vigo', 'celta'],
  'as roma': ['as roma', 'roma'],
  'west ham': ['west ham', 'west ham united'],
  'aston villa': ['aston villa', 'villa'],
  'leeds': ['leeds united', 'leeds utd', 'leeds'],
  'leeds united': ['leeds united', 'leeds utd', 'leeds'],
  '76ers': ['76ers', 'philadelphia 76ers', 'sixers'],
};

export async function fetchAllSchedules(channels = {}, options = {}) {
  const shouldLink = options.linkChannels !== false;
  const maxBytes =
    typeof options?.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.round(options.maxBytes)
      : MAX_SCHEDULE_BYTES;
  const io = {
    safeFetchExternal: options.safeFetchExternal || defaultSafeFetchExternal,
    releaseResponse: options.releaseResponse || defaultReleaseResponse,
    readResponseJsonWithLimit: options.readResponseJsonWithLimit || defaultReadResponseJsonWithLimit,
  };
  const range = getDateRange();

  const tasks = ESPN_FEEDS.map(feed => {
    if (feed.league !== 'F1') {
      return fetchESPNFeed(feed, range, io, maxBytes);
    }
    // Run Jolpi F1 fallback inside the F1 task so it executes concurrently with other feeds
    return fetchESPNFeed(feed, range, io, maxBytes).then(async (f1Res) => {
      if (f1Res.events.length > 0) return f1Res;
      try {
        const f1Fallback = await fetchJolpiF1Fallback(io, maxBytes);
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

function getEnv(key) {
  return typeof process !== 'undefined' && process && process.env ? process.env[key] : undefined;
}

async function fetchESPNFeed(feed, range, io, maxBytes = MAX_SCHEDULE_BYTES) {
  const espnRoot = (getEnv('ACEDECK_ESPN_BASE_URL') || 'https://site.api.espn.com/apis/site/v2/sports').replace(/\/+$/, '');
  const baseUrl = `${espnRoot}/${feed.path}/scoreboard`;
  const urlsToTry = [`${baseUrl}?dates=${range}`, baseUrl];

  let res = null;
  let lastErr = null;

  for (let idx = 0; idx < urlsToTry.length; idx++) {
    const url = urlsToTry[idx];
    lastErr = null;
    const attemptTimeoutMs = idx === 0 ? FEED_TIMEOUT_MS : Math.min(FEED_TIMEOUT_MS, 5000);
    try {
      const r = await io.safeFetchExternal(
        url,
        { headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' } },
        attemptTimeoutMs
      );
      if (r.ok) {
        res = r;
        break;
      }
      io.releaseResponse(r);
      res = r;
      // Only fall back to baseUrl without ?dates= when the dated query returned 400 or 404
      if (idx === 0 && r.status !== 400 && r.status !== 404) {
        break;
      }
    } catch (err) {
      res = null;
      lastErr = err;
      if (err?.code === 'ERR_BLOCKED_URL' || err?.code === 'ERR_TOO_MANY_REDIRECTS') {
        break;
      }
    }
  }

  if (!res || !res.ok) {
    if (lastErr) {
      if (lastErr?.code === 'ERR_BLOCKED_URL') {
        return { status: 'error', events: [], error: lastErr.message || 'Invalid or blocked redirect URL' };
      }
      if (lastErr?.code === 'ERR_TOO_MANY_REDIRECTS') {
        return { status: 'error', events: [], error: lastErr.message || 'Too many redirects' };
      }
      const isTimeout = lastErr?.name === 'AbortError' || lastErr?.name === 'TimeoutError';
      return {
        status: isTimeout ? 'timeout' : 'error',
        events: [],
        error: isTimeout ? 'Timeout (10s)' : String(lastErr?.message || lastErr),
      };
    }
    const statusLabel = res?.status ? `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}` : (res?.statusText || 'HTTP error');
    return { status: 'error', events: [], error: statusLabel };
  }

  try {
    const data = await io.readResponseJsonWithLimit(res, maxBytes);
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
    if (err?.code === 'ERR_BODY_TOO_LARGE') {
      return { status: 'error', events: [], error: 'JSON response exceeded size limit' };
    }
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

async function fetchJolpiF1Fallback(io, maxBytes = MAX_SCHEDULE_BYTES) {
  const jolpiUrl = getEnv('ACEDECK_JOLPI_F1_URL') || 'https://api.jolpi.ca/ergast/f1/current.json';
  const res = await io.safeFetchExternal(
    jolpiUrl,
    { headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' } },
    FEED_TIMEOUT_MS
  );
  if (!res.ok) {
    io.releaseResponse(res);
    return [];
  }
  const data = await io.readResponseJsonWithLimit(res, maxBytes);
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

function stripDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0E00-\u0E7F+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildPhraseRegex(term) {
  const escaped = escapeRegExp(term).replace(/\\ /g, '\\s+');
  const startBoundary = /^[a-z0-9]/i.test(term) ? '(?:^|[^a-z0-9])' : '(?:^|\\s)';
  const endBoundary = /[a-z0-9]$/i.test(term) ? '(?:$|[^a-z0-9])' : '(?:$|\\s)';
  return new RegExp(`${startBoundary}${escaped}${endBoundary}`, 'i');
}

function normalizeBroadcastHints(rawHints, league) {
  const out = [];
  const seen = new Set();
  const pushTerm = (t) => {
    const clean = String(t || '').replace(/\s+/g, ' ').trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  };

  for (const raw of rawHints || []) {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim();
    if (clean.length < 2) continue;
    const lower = clean.toLowerCase();

    // 2026+ F1 US exclusive broadcaster is Apple TV (4K Dolby Vision HDR); allow matching F1 feeds when present in library
    if (league === 'F1' && (lower === 'apple tv' || lower === 'apple tv+' || lower === 'apple tv f1')) {
      pushTerm('Apple TV F1');
      pushTerm('Apple TV+');
      continue;
    }

    if (IGNORED_STREAMING_HINTS.has(lower)) continue;
    // Ignore regional NBA/NFL team-code partner feeds like "DAZN SAS", "DAZN LAL"
    if (/^dazn\s+[a-z]{2,4}$/i.test(clean) && !/^dazn\s+(?:f1|uk|es|de|it|bar|max)$/i.test(clean)) {
      continue;
    }
    // Avoid US "TNT" matching UK "TNT Sports" for US sports events (UK TNT Sports arrives as "TNT Sports")
    if (lower === 'tnt' && (league === 'NBA' || league === 'NFL' || league === 'Golf' || league === 'Tennis' || league === 'UFC')) {
      continue;
    }

    if (Object.prototype.hasOwnProperty.call(BROADCAST_HINT_ALIASES, lower)) {
      for (const alias of BROADCAST_HINT_ALIASES[lower]) pushTerm(alias);
    } else {
      pushTerm(clean);
    }
  }
  return out;
}

/**
 * Guard against cross-sport / cross-league channel mismatches:
 * - Blocks "Paramount+ UFC" for football, "CBS Sports Golazo" for NFL/Golf,
 *   "DAZN LaLiga" for Bundesliga, studio news desks ("CBS Sports HQ", "NBC Sports NOW"), etc.
 */
function isChannelCompatibleWithLeague(ch, league) {
  const name = ch.nameLower;
  const cat = ch.category || '';

  // Never link pure movie or news channels unless their name explicitly carries a sports brand
  if ((cat === 'movies' || cat === 'docs_news') && !/\b(sport|ufc|nba|nfl|golf|tennis|f1|espn|fox|cbs|nbc)\b/i.test(name)) {
    return false;
  }

  // Reject 24/7 studio/highlights desks and non-sport lifestyle/entertainment sub-channels
  if (/\b(?:sports?\s+news|sports?\s+hq|espn\s*news|nbc\s+sports?\s+now|lx\s+home|lifestyle|home|kids|music|weather|shopping)\b/i.test(name)) {
    return false;
  }

  if (!league) return true;

  const isFootball = FOOTBALL_LEAGUES.has(league);

  if (league !== 'UFC' && /\b(ufc|mma|fight\s*(?:pass|night|club|tv|network)|boxing|wwe|aew|combat|muay\s*thai|kickboxing)\b/i.test(name)) {
    return false;
  }
  if (!isFootball && /\b(golazo|premier\s*league|la\s*liga|laliga|hypermotion|liga\s*de\s*campeones|futbol|f[uú]tbol|soccer|football|mutv|lfctv|real\s*madrid\s*tv)\b/i.test(name)) {
    return false;
  }
  if (isFootball) {
    if (league !== 'LaLiga' && /\b(la\s*liga|laliga|hypermotion)\b/i.test(name)) return false;
    if (league !== 'EPL' && /\b(premier\s*league|true\s*premier)\b/i.test(name)) return false;
    if (league !== 'UCL' && /\b(liga\s*de\s*campeones|champions\s*league)\b/i.test(name)) return false;
  }
  if (league !== 'F1' && /\b(f1|formula\s*1|motogp|moto\s*gp|motorsport|nascar|indycar|wsbk)\b/i.test(name)) {
    return false;
  }
  if (league !== 'NBA' && /\b(nba|baloncesto|basketball|b[aá]squet)\b/i.test(name)) return false;
  if (league !== 'NFL' && /\bnfl\b/i.test(name)) return false;
  if (league !== 'Tennis' && /\b(tennis|tenis)\b/i.test(name)) return false;
  if (league !== 'Golf' && /\bgolf\b/i.test(name)) return false;
  if (/\b(cricket|rugby|cycling|ciclismo|handball|balonmano|baseball|mlb|hockey|nhl)\b/i.test(name)) return false;

  return true;
}

function scoreNetworkCandidate(ch, termLower) {
  const name = ch.nameLower;
  let score = 0;

  if (name === termLower) score += 100;
  else if (name.startsWith(termLower)) score += 45;
  else score += 15;

  const termHasNumber = /\b\d+\b/.test(termLower);
  if (!termHasNumber) {
    const remainder = name.startsWith(termLower) ? name.slice(termLower.length).trim() : '';
    const trailingNum = name.match(/\b(\d+)\s*$/);
    if (name === termLower) {
      score += 32;
    } else if (remainder && /^\d+$/.test(remainder)) {
      // Pure numbered flagship (e.g. "DAZN 1", "TNT Sports 1", "beIN SPORTS 1")
      const n = Number(remainder);
      if (n === 1) score += 30;
      else if (n === 2) score += 16;
      else if (n === 3) score += 6;
    } else if (!trailingNum && remainder) {
      // Extra non-numeric words after the brand (e.g. "Golf Channel Latin America", "DAZN Baloncesto")
      score -= 16;
    } else if (trailingNum) {
      const n = Number(trailingNum[1]);
      if (n === 1) score += 14;
      else if (n === 2) score += 6;
    }
  }

  // Prefer flagship feed over overflow/niche sub-brands unless explicitly requested
  for (const [niche, nicheRe] of NICHE_SUBBRAND_PATTERNS) {
    if (!termLower.includes(niche) && nicheRe.test(name)) {
      score -= 18;
    }
  }

  // Penalize legacy composite slash names (e.g. "BT Sport / ESPN") so clean flagship channels win
  if (name.includes('/')) {
    score -= 35;
  }

  score += ch.tierRank * 8 + ch.healthRank * 4 + (ch.curationScore || 0) * 0.1;
  return score;
}

function findBestNetworkMatch(networkChannels, rawTerm, league, seen) {
  const term = String(rawTerm || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (term.length < 2) return null;

  const phraseRe = buildPhraseRegex(term);
  let best = null;
  let bestScore = -Infinity;

  for (const ch of networkChannels) {
    if (seen.has(ch.key)) continue;
    if (!isChannelCompatibleWithLeague(ch, league)) continue;
    if (!phraseRe.test(ch.nameLower)) continue;

    // Extra guard: bare "NBC" must not match "CNBC" (already handled by phraseRe, double-checked)
    if (term === 'nbc' && /\bcnbc\b/i.test(ch.nameLower)) continue;

    const s = scoreNetworkCandidate(ch, term);
    if (s > bestScore) {
      bestScore = s;
      best = ch;
    }
  }

  return best;
}

function buildTeamVariants(rawSide, league = '') {
  const norm = stripDiacritics(rawSide);
  if (!norm || norm.length < 3) return [];
  const variants = new Set([norm]);

  const addSynonyms = (key) => {
    if (key === 'spurs') {
      if (league === 'NBA') {
        variants.add('san antonio');
        variants.add('san antonio spurs');
        variants.add('spurs');
      } else if (FOOTBALL_LEAGUES.has(league)) {
        variants.add('tottenham');
        variants.add('tottenham hotspur');
        variants.add('spurs');
      } else {
        variants.add('spurs');
      }
      return;
    }
    if (Object.prototype.hasOwnProperty.call(TEAM_SYNONYMS, key)) {
      for (const syn of TEAM_SYNONYMS[key]) variants.add(syn);
    }
  };

  addSynonyms(norm);

  // Also strip common club affixes ("fc", "cf", "sc", "ac", "as", "fk", "sv", "afc")
  const stripped = norm.replace(/\b(?:fc|cf|sc|ac|as|fk|sv|afc|ud|cd|rc)\b/g, '').replace(/\s+/g, ' ').trim();
  if (stripped.length >= 3) {
    variants.add(stripped);
    addSynonyms(stripped);
  }

  return Array.from(variants).filter(v => v.length >= 3);
}

function matchEventTitledChannels(ev, eventChannels, seen, limit = 4) {
  const rawTitle = String(ev.title || '');
  // For "UFC 310 — A vs B" or "Tourney — P1 vs P2", inspect the matchup segment after "—"
  const matchupPart = rawTitle.includes('—') ? rawTitle.split('—').pop() : rawTitle;
  const parts = String(matchupPart || '').split(/\s+vs\.?\s+/i);
  if (parts.length !== 2) return [];

  const sideA = buildTeamVariants(parts[0], ev.league);
  const sideB = buildTeamVariants(parts[1], ev.league);
  if (sideA.length === 0 || sideB.length === 0) return [];

  const regexA = sideA.map(v => buildPhraseRegex(v));
  const regexB = sideB.map(v => buildPhraseRegex(v));

  const matched = [];
  for (const ch of eventChannels) {
    if (seen.has(ch.key)) continue;
    if (!isChannelCompatibleWithLeague(ch, ev.league)) continue;
    const hitA = regexA.some(re => re.test(ch.normName));
    if (!hitA) continue;
    const hitB = regexB.some(re => re.test(ch.normName));
    if (!hitB) continue;
    matched.push(ch);
  }

  // Prefer smooth / higher-quality / marquee network event streams
  matched.sort((a, b) =>
    (b.healthRank - a.healthRank) ||
    (b.curationScore - a.curationScore) ||
    a.nameLower.localeCompare(b.nameLower)
  );

  return matched.slice(0, limit);
}

/**
 * Smart Broadcast-to-Channel Auto-Matcher (Hybrid Confirmed + Suggested).
 *
 * Pass 1 (Confirmed): Exact team-vs-team event-titled streams in library.
 * Pass 2 (Confirmed): Strict whole-word ESPN broadcastHints with sport/league guards.
 * Pass 3 (Suggested): Curated league fallback networks (clearly tagged so ChannelCard
 *                     never displays false-positive red LIVE banners for unconfirmed guesses).
 */
export function linkEventsToChannels(events, channels) {
  const networkChannels = [];
  const eventChannels = [];

  for (const [key, ch] of Object.entries(channels || {})) {
    if (!ch || typeof ch !== 'object' || Array.isArray(ch)) continue;
    const { tier, curationScore } = ch.tier && typeof ch.curationScore === 'number'
      ? { tier: ch.tier, curationScore: ch.curationScore }
      : curateChannel(ch);

    if (tier === 'junk') continue;
    const ids = Array.isArray(ch.ids) ? ch.ids.filter(i => i && typeof i === 'object') : [];
    if (ids.length === 0) continue;
    const primary = ids.find(i => i.isPrimary) || ids[0];
    let rating = primary?.lastProbe?.rating;
    if (rating === 'dead') {
      const aliveBackup =
        ids.find(i => i.lastProbe?.rating === 'smooth') ||
        ids.find(i => !i.lastProbe?.rating || i.lastProbe?.rating === 'untested') ||
        ids.find(i => i.lastProbe?.rating === 'unstable');
      if (!aliveBackup) continue;
      rating = aliveBackup.lastProbe?.rating || 'untested';
    }

    const healthRank = rating === 'smooth' ? 3 : (!rating || rating === 'untested') ? 2 : 1;
    const tierRank = tier === 'S' ? 3 : tier === 'A' ? 2 : 1;
    const canonicalName = ch.canonicalName || '';

    const entry = {
      key,
      nameLower: canonicalName.toLowerCase(),
      normName: stripDiacritics(canonicalName),
      category: ch.manualCategory || ch.category || 'international',
      tierRank,
      healthRank,
      curationScore,
    };

    if (isEventTitledChannel(canonicalName)) {
      eventChannels.push(entry);
    } else {
      networkChannels.push(entry);
    }
  }

  networkChannels.sort((a, b) =>
    (b.tierRank - a.tierRank) ||
    (b.healthRank - a.healthRank) ||
    (b.curationScore - a.curationScore)
  );

  return (Array.isArray(events) ? events : []).filter(ev => ev && typeof ev === 'object').map(ev => {
    const isManualEvent =
      ev.manualLinks === true ||
      ev.origin === 'manual' ||
      ev.source === 'manual' ||
      ev.source === 'paste';

    if (isManualEvent && (ev.manualLinks === true || (Array.isArray(ev.linkedChannels) && ev.linkedChannels.length > 0))) {
      const preserved = Array.isArray(ev.linkedChannels) ? [...ev.linkedChannels] : [];
      return {
        ...ev,
        linkedChannels: preserved,
        confirmedChannels: preserved,
        channelMatchQuality: 'manual',
      };
    }

    const matchedKeys = [];
    const confirmedKeys = [];
    const seen = new Set();
    const matchedTerms = new Set();

    // Pass 1: Exact match-specific event-titled streams (both teams must match)
    const exactEventMatches = matchEventTitledChannels(ev, eventChannels, seen, 4);
    for (const m of exactEventMatches) {
      seen.add(m.key);
      matchedKeys.push(m.key);
      confirmedKeys.push(m.key);
    }

    // Pass 2: Strict ESPN broadcastHints matching against permanent TV networks
    const hintTerms = normalizeBroadcastHints(ev.broadcastHints || [], ev.league);
    for (const term of hintTerms) {
      if (matchedKeys.length >= 4) break;
      const termKey = term.toLowerCase();
      if (matchedTerms.has(termKey)) continue;
      const match = findBestNetworkMatch(networkChannels, term, ev.league, seen);
      if (match) {
        seen.add(match.key);
        matchedTerms.add(termKey);
        matchedKeys.push(match.key);
        confirmedKeys.push(match.key);
      }
    }

    // Pass 3: Curated league fallback networks (tagged as suggested, NOT confirmed)
    const leagueTerms = LEAGUE_NETWORKS[ev.league] || [];
    for (const term of leagueTerms) {
      if (matchedKeys.length >= 4) break;
      const termKey = term.toLowerCase();
      if (matchedTerms.has(termKey)) continue;
      const match = findBestNetworkMatch(networkChannels, term, ev.league, seen);
      if (match) {
        seen.add(match.key);
        matchedTerms.add(termKey);
        matchedKeys.push(match.key);
      }
    }

    const channelMatchQuality = confirmedKeys.length > 0
      ? 'confirmed'
      : matchedKeys.length > 0
        ? 'suggested'
        : undefined;

    return {
      ...ev,
      linkedChannels: matchedKeys,
      confirmedChannels: confirmedKeys,
      ...(channelMatchQuality ? { channelMatchQuality } : {}),
    };
  });
}

/**
 * Merge freshly fetched auto schedule events with existing store schedule:
 * - Preserves pure manual/paste events
 * - Preserves user-edited channel links (`manualLinks: true` or legacy edited `auto-*`)
 *   while still refreshing live status, scoreText, clockText, and kickoff times from ESPN.
 */
export function mergeSyncedSchedule(existingSchedule, freshAutoEvents, channels) {
  const existing = Array.isArray(existingSchedule) ? existingSchedule : [];
  const manualEvents = [];
  const manualOverridesById = new Map();

  for (const ev of existing) {
    if (!ev) continue;
    const isAutoId = String(ev.id || '').startsWith('auto-');
    if (!isAutoId && ev.origin !== 'auto') {
      manualEvents.push(ev);
      continue;
    }
    if (ev.manualLinks === true || (isAutoId && ev.origin === 'manual')) {
      manualOverridesById.set(ev.id, ev);
    }
  }

  const linkedAuto = linkEventsToChannels(freshAutoEvents || [], channels);
  const mergedAuto = linkedAuto.map(ev => {
    const override = manualOverridesById.get(ev.id);
    if (!override) return ev;

    const validOverrideKeys = (override.linkedChannels || []).filter(k =>
      Object.prototype.hasOwnProperty.call(channels || {}, k)
    );
    return {
      ...ev,
      linkedChannels: validOverrideKeys,
      confirmedChannels: validOverrideKeys,
      manualLinks: true,
      channelMatchQuality: 'manual',
      origin: 'auto',
    };
  });

  return [...manualEvents, ...mergedAuto].sort(compareStartTime);
}
