// ── Shared Channel Normalization, Categorization, Curation & Stream Ranking Rules ──
// Single source of truth used by both server/ and src/ (Node 16+ & Vite/Browser).

const QUALITY_TAG_RE = /\b(HD|FHD|UHD|4K|2160[pi]|1080[pi]|720p|576p|480p|50fps|60fps|HDR10\+?|HDR|DV|Dolby\s*Vision|HEVC|H\.?265)\b/gi;
const NOISE_RE = /\b(HD|FHD|UHD|4K|2160[pi]?|1080[pi]?|720p|576p|480p|50fps|60fps|HDR10\+?|HDR|DV|Dolby\s*Vision|backup|donor|h\.?265|hevc|sd)\b/gi;
const ULTRA_HD_TAG_RE = /^(4K|UHD|2160[PI]|HDR|HDR10\+?|DV)$/i;
const ULTRA_HD_TEXT_RE = /\b(4K|UHD|2160[pi]|HDR10\+?|HDR|DV|Dolby\s*Vision)\b/i;
const HIGH_FPS_TAG_RE = /^(50FPS|60FPS)$/i;
const HIGH_FPS_TEXT_RE = /\b(50fps|60fps)\b/i;

function normalizeQualityTag(rawTag) {
  const upper = String(rawTag || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (upper === 'DOLBY VISION') return 'DV';
  if (upper === 'H265' || upper === 'H.265') return 'HEVC';
  return upper;
}

/** Check whether a single quality tag represents 4K / UHD / HDR ultra-sharp video */
export function isUltraHdQualityTag(tag) {
  return ULTRA_HD_TAG_RE.test(String(tag || '').trim());
}

/** Check whether a single quality tag represents 50/60fps high frame rate */
export function isHighFrameRateTag(tag) {
  return HIGH_FPS_TAG_RE.test(String(tag || '').trim());
}

/** Check whether a StreamID carries 4K / UHD / 2160p / HDR / Dolby Vision quality metadata */
export function isUltraHdStream(sid) {
  if (!sid || typeof sid !== 'object') return false;
  const qTags = Array.isArray(sid.qualityTags) ? sid.qualityTags : [];
  if (qTags.some(isUltraHdQualityTag)) return true;
  if (typeof sid.originalName === 'string' && ULTRA_HD_TEXT_RE.test(sid.originalName)) return true;
  return false;
}

// Flag emoji -> ISO-ish region code
const FLAG_TO_REGION = {
  '🇬🇧': 'UK',
  '🇺🇸': 'US',
  '🇪🇸': 'ES',
  '🇩🇪': 'DE',
  '🇫🇷': 'FR',
  '🇮🇹': 'IT',
  '🇵🇹': 'PT',
  '🇹🇷': 'TR',
  '🇹🇭': 'TH',
  '🇳🇱': 'NL',
  '🇧🇪': 'BE',
  '🇵🇱': 'PL',
  '🇷🇺': 'RU',
  '🇧🇷': 'BR',
  '🇲🇽': 'MX',
  '🇦🇷': 'AR',
  '🇮🇱': 'IL',
  '🇺🇦': 'UA',
  '🇦🇺': 'AU',
  '🇨🇦': 'CA',
};

// Map region/country words & codes -> canonical 2-letter tag
const REGION_TOKEN_MAP = {
  uk: 'UK', gb: 'UK', britain: 'UK',
  en: 'EN', eng: 'EN', english: 'EN',
  us: 'US', usa: 'US',
  th: 'TH', tha: 'TH', thai: 'TH', thailand: 'TH',
  es: 'ES', esp: 'ES', spain: 'ES', espanol: 'ES', español: 'ES', spanish: 'ES',
  de: 'DE', ger: 'DE', germany: 'DE', deutsch: 'DE',
  it: 'IT', ita: 'IT', italy: 'IT', italian: 'IT',
  fr: 'FR', fra: 'FR', france: 'FR', french: 'FR',
  pt: 'PT', por: 'PT', portugal: 'PT', portuguese: 'PT',
  tr: 'TR', tur: 'TR', turk: 'TR', turkey: 'TR', turkish: 'TR',
  ar: 'AR', ara: 'AR', arabic: 'AR', mena: 'AR',
  be: 'BE', bel: 'BE', belgium: 'BE',
  nl: 'NL', nld: 'NL', netherlands: 'NL', dutch: 'NL',
  pl: 'PL', pol: 'PL', poland: 'PL', polish: 'PL',
  ru: 'RU', rus: 'RU', russia: 'RU', russian: 'RU',
  br: 'BR', bra: 'BR', brazil: 'BR',
  mx: 'MX', mex: 'MX', mexico: 'MX',
  latam: 'LATAM',
  au: 'AU', aus: 'AU', australia: 'AU',
  ca: 'CA', can: 'CA', canada: 'CA',
  il: 'IL', israel: 'IL',
  ua: 'UA', ukraine: 'UA',
};

// Brands where a country/language token is part of the official channel identity
const PROTECTED_REGION_BRAND_RE = /\b(usa\s*network|france\s*24|thai\s*pbs|al\s*jazeera\s*english|dw\s*(english|deutsch)|bbc\s*america|bbc\s*brit|bbc\s*world|english\s*club|beIN\s*sports?\s*xtra\s*en\s*espanol)\b/i;

// Leading/trailing decorative emojis & flag emojis (region extracted before stripping)
const DECORATIVE_EMOJI_RE = /[\u{1F1E6}-\u{1F1FF}\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]/gu;

// Distributor / scraper spam cleanup patterns
const M3U_ATTR_BLEED_RE = /^.*?(?:group-title|tvg-name|http-user-agent)="[^"]*"[^,]*,/i;
const ARROW_DISTRIBUTOR_RE = /\s*(?:-->|->|=>)\s*(?:new\s*loop|new\s*era|elcano|shickat|sportv|tronoss|backup|main).*$/i;
const PIPE_URL_OR_DIST_RE = /\s*\|\s*(?:https?:\/\/|ipfs\.io|shickat|elcano|new\s*era|new\s*loop|vpn|zeronet).*$/i;
const RAW_URL_RE = /\bhttps?:\/\/\S+/gi;
const DISTRIBUTOR_WORDS_RE = /\b(?:shickat(?:\.\w+)?|elcano(?:\.\w+)?|zeronet|new\s*era|new\s*loop|tronoss)\b/gi;
const ENLACE_SUFFIX_RE = /(?:\s*[·•|-]\s*|\s+)(?:enlace|link|opci[oó]n|opcion|option|stream|mirror|server|srv)\s*#?\d*\s*$/i;
const SERVER_PREFIX_RE = /^(?:server|srv|link|stream|mirror|option|opci[oó]n|enlace)\s*#?\d+\s*[:\-–—|]\s*/i;
// New Era / Elcano 4-hex suffix e.g. "DAZN F1  dc14 - E" / "DAZN F1  6422 - NE" / "895d - E2"
const SHORT_HEX_DIST_SUFFIX_RE = /\s+[a-f0-9]{4}\s*-\s*(?:E\d*|NE\d*|NL\d*|S\d*|EL\d*)\s*$/i;

const HARD_JUNK_RE = /(?:^|\W)18\+(?=\W|$)|\b(xxx|adult|erotic|porn|brazzers|hustler|penthouse|playboy|dorcel|redlight|vivid|sex|naughty|babes|strip|casino|gambl\w*|bet365|1xbet|teleshop\w*|shopping|home\s*shop|test\s*card|color\s*bars|offline|no\s*signal|unknown|unnamed|placeholder|novedades|bloqueos|version\s*definitiva)\b|^[a-f0-9]{32,40}$/i;

const TIER_S_RE = [
  // Premier League / European Football
  /\bsky\s*sports?\s*(main\s*event|premier\s*league|football|arena|mix|pl)\b/i,
  /\btnt\s*sports?\s*([1-4]|ultimate)?\b/i,
  /\bbt\s*sports?\s*([1-4]|espn)?\b/i,
  /\busa\s*network\b/i,
  /\boptus\s*sport/i,
  /\bastro\s*super\s*sport/i,
  /\bsuper\s*sport\s*(premier\s*league|football|grandstand|variety|la\s*liga|action)/i,
  /\bsetanta\s*sports?/i,
  /\bdazn\s*([1-4]|laliga|la\s*liga|uk|es|de|f1|boxing|bar)?\b/i,
  /\b(movistar|m\+?\.?)\s*(la\s*liga|liga\s*de\s*campeones|champions|deportes|f1)\b/i,
  /\btrue\s*premier\s*football/i,
  /\bmonomax\b/i,
  // beIN SPORTS (All)
  /\bbein\s*sports?/i,
  // Combat Sports (Marquee)
  /\bufc\b/i,
  /\bone\s*(championship|lumpinee|friday\s*fights|fc)\b/i,
  /\bmuay\s*thai\b|มวยไทย|\bthai\s*fight\b|\brws\b/i,
  // Formula 1 & Motorsport
  /\bapple\s*tv\+?\s*(?:f1|formula\s*1)\b/i,
  /\bsky\s*sports?\s*f1\b/i,
  /\bf1\s*tv(\s*(?:pro|premium))?\b|\bf1tv\b|\bformula\s*1\b/i,
  /\beurosport\s*[12]?\b/i,
  /\bmotogp\b|\bmoto\s*gp\b/i,
  /\bservus\s*tv\b/i,
  /\borf\s*(1|2|sport)\b/i,
  /\bsrf\s*(1|2|zwei|info)\b/i,
  /\brtl\b(?!.*shopping)/i,
  // Thai TV & Sports (Clean Whitelist — word boundaries prevent "23 HD" matching "3 HD")
  /(ช่อง\s*3(?:\b|[^\d])|\b3\s*hd\b|\bch\s*3\b|\bchannel\s*3\b)/i,
  /(ช่อง\s*7(?:\b|[^\d])|\b7\s*hd\b|\bch\s*7\b|\bchannel\s*7\b)/i,
  /\bone\s*31\b|ช่อง\s*one/i,
  /\bmono\s*29\b/i,
  /\bpptv(\s*hd)?(\s*36)?\b/i,
  /\bthairath\b|ไทยรัฐ/i,
  /\bworkpoint\b|เวิร์คพอยท์/i,
  /\bamarin\b|อมรินทร์/i,
  /\bthai\s*pbs\b|ไทยพีบีเอส/i,
  /\btrue\s*4u\b/i,
  /\bgmm\s*25\b/i,
  /\bnation\s*tv\b/i,
  /\bt-?sports?\b/i,
  /\btrue\s*sports?\b/i,
  /\bais\s*play\b/i,
  /\bnbt\b/i,
  /\bmcot\b|ช่อง\s*9(?:\b|[^\d])/i,
];

const TIER_A_RE = [
  // US & International Sports
  /\bespn\s*([1-4]|deportes|plus|\+|u|news)?\b/i,
  /\bfox\s*sports?\s*([12]|deportes|plus)?\b/i,
  /\bcbs\s*sports?/i,
  /\bnbc\s*sports?/i,
  /\btsn\s*[1-5]?\b/i,
  /\bsport\s*tv\s*[1-6]?\b/i,
  /\bcanal\+?\s*sports?/i,
  /\beleven\s*sports?/i,
  /\bviaplay\b/i,
  /\bmatch!?\s*(premier|arena|futbol|football|tv)\b/i,
  /\bokko\s*sport/i,
  /\bnfl\s*(network|redzone)\b/i,
  /\bnba\s*tv\b/i,
  /\btennis\s*channel\b/i,
  /\bgolf\s*channel\b/i,
  /\bmlb(\s*network)?\b|\bnhl(\s*network)?\b/i,
  /\bsportsnet\b/i,
  /\bwsbk\b|\bnascar\b|\bindycar\b/i,
  /\bla\s*liga(\s*tv)?\b|\bmutv\b|\blfctv\b|\breal\s*madrid\s*tv\b/i,
  /\bsky\s*sports?\b/i,
  /\bpremier\s*sports?\b/i,
  /\bziggo\s*sport/i,
  /\bapple\s*tv\+?\b/i,
  // Combat Sports
  /\bwwe\b/i,
  /\baew\b/i,
  /\bboxing\b|\btop\s*rank\b|\bmatchroom\b|\bpbc\b/i,
  /\bbellator\b|\bpfl\b|\bglory\b/i,
  /\bfight\s*(network|sports|club|pass|tv|night)\b/i,
  /\bmma\b|\bkickboxing\b|มวย/i,
  // Movies & Entertainment
  /\bhbo\b/i,
  /\bcinemax\b/i,
  /\bshowtime\b/i,
  /\bstarz\b/i,
  /\bparamount\b/i,
  /\bwarner(\s*tv)?\b/i,
  /\baxn\b/i,
  /\bamc\b/i,
  /\btcm\b/i,
  /\bmgm\b/i,
  /\brakuten\b/i,
  /\b(fx|fxm|fxx)\b/i,
  /\bsyfy\b/i,
  /\bcomedy\s*central\b/i,
  /\bsony\s*movies?\b/i,
  /\btrue\s*film\b/i,
  /\bpluto\s*movies?\b|\bplex\s*movies?\b/i,
  // Documentaries & News
  /\bdiscovery\b/i,
  /\bnational\s*geographic\b|\bnat\s*geo\b/i,
  /\bhistory(\s*channel)?\b/i,
  /\banimal\s*planet\b/i,
  /\bsmithsonian\b/i,
  /\blove\s*nature\b/i,
  /\bbbc\s*(one|two|three|four|news|world|earth|sport|america|brit|first|hd|fhd|uk|1|2|3|4)\b|^bbc$/i,
  /\bcnn\b/i,
  /\bal\s*jazeera\b/i,
  /\bbloomberg\b/i,
  /\bcnbc\b/i,
  /\bsky\s*news\b/i,
  /\bfrance\s*24\b/i,
  /\bdw(\s*(tv|news|english|deutsch))?\b/i,
  /\bnhk\s*world\b/i,
  /\beuronews\b/i,
  /\breuters\b/i,
  /\bpbs\b/i,
];

const TIER_B_CONTENT_RE = /\b(sport|sports|football|soccer|racing|motorsport|tennis|golf|fight|boxing|mma|combat|wrestling|kickboxing|nba|nfl|nhl|mlb|cricket|rugby|volley|liga|league|cup|arena|stadium|movie|movies|cinema|film|films|series|drama|action|comedy|thriller|sci-?fi|entertainment|documentary|docs?|nature|wildlife|history|science|earth|planet|news|world\s*news|tv\s*news|business|finance)\b|กีฬา|มวย|หนัง|ภาพยนตร์|สารคดี|ข่าว|บันเทิง/i;

const TIER_B_TAG_RE = /(sport|f[uú]tbol|combat|fight|boxing|mma|movie|film|cinema|series|entertainment|documentary|\bdocs?\b|news|science|nature|laliga|champions)/i;

const NON_TARGET_SCRIPT_RE = /[\u0400-\u04FF\u0600-\u06FF\u0590-\u05FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0900-\u097F]/;

const SOFT_JUNK_RE = /\b(church|gospel|bible|jesus|allah|quran|islam|worship|prayer|parliament|senate|municipal|weather|traffic|webcam|cam\s*\d+|cctv|radio|fm\s*\d+|music\s*box|karaoke|promo|barker|info\s*channel)\b/i;

// Ephemeral single-match stream titles (e.g. "3h00 Juventus vs Sassuolo 5 DAZN 1", "Arsenal vs Chelsea Sky Sports")
const EVENT_MATCH_TITLE_RE = /(?:^|[\s\-–—:|])[a-zA-Z0-9\u00C0-\u024F\u0E00-\u0E7F]{2,}\s+\bvs\.?\s+[a-zA-Z0-9\u00C0-\u024F\u0E00-\u0E7F]{2,}/i;
const EVENT_TIME_PREFIX_RE = /^\d{1,2}[h:]\d{2}\s+/i;

/** Detect ephemeral match-specific stream names so they don't pollute permanent Tier S/A TV channels */
export function isEventTitledChannel(name) {
  const str = String(name || '').trim();
  if (!str) return false;
  if (EVENT_MATCH_TITLE_RE.test(str)) return true;
  if (EVENT_TIME_PREFIX_RE.test(str) && /\b(?:vs\.?|v\.)\b/i.test(str)) return true;
  return false;
}

const CATEGORY_RULES = [
  ['bein', /\bbein\b/i],
  ['combat', /\b(ufc|one\s*(championship|lumpinee|friday\s*fights|fc)|muay\s*thai|rws|thai\s*fight|dazn\s*boxing|boxing|top\s*rank|matchroom|pbc|wwe|aew|bellator|pfl|glory|fight\s*(network|sports|club|pass|tv|night)|combat|mma|kickboxing)\b|มวยไทย|มวย/i],
  ['f1', /\b(f1|formula.?1|motogp|moto\s*gp|motorsport|sky.?sports?.?f1|movistar.?f1|dazn.?f1|f1.?tv|f1tv|apple\s*tv\+?\s*(?:f1|formula.?1)|wsbk|nascar|indycar)\b/i],
  ['thai', /\b(monomax|mono\s*29|true\s*(premier|sports?|4u|film)|ais\s*play|pptv|thairath|one\s*31|workpoint|amarin|t-?sports?|ch(?:annel)?\s*[37]|3\s*hd|7\s*hd|gmm(\s*25)?|nation(\s*tv|\s*22)?|thai\s*pbs|mcot|nbt)\b|[\u0E00-\u0E7F]/i],
  ['football', /\b(premier(\s*league)?|epl|sky\s*sports?\s*(main(\s*event)?|football|premier(\s*league)?|pl)|tnt\s*sports?|bt\s*sports?|usa\s*network|optus(\s*sport)?|astro\s*super\s*sport|setanta(\s*sports?)?|dazn|movistar\s*(la\s*liga|liga\s*de\s*campeones)|m\+?\s*(la\s*liga|liga\s*de\s*campeones)|super\s*sport|la\s*liga(\s*tv)?|mutv|lfctv|real\s*madrid\s*tv)\b/i],
  ['sports', /\b(espn|fox\s*sports?|cbs\s*sports?|nbc\s*sports?|tsn|sport\s*tv|canal\+?\s*sports?|eleven\s*sports?|viaplay|eurosport|nba(\s*tv)?|nfl(\s*(network|redzone))?|tennis\s*channel|golf\s*channel|mlb|nhl|sportsnet|sky\s*sports?|ziggo\s*sport|premier\s*sports?|movistar\s*deportes|apple\s*tv\+?)\b/i],
  ['movies', /\b(hbo|cinemax|showtime|starz|paramount|amc|tcm|mgm|warner(\s*tv)?|axn|fx|fxm|fxx|syfy|comedy\s*central|rakuten|pluto\s*movies?|plex\s*movies?|sony\s*movies?|movies?|cinema|films?|series|entertainment)\b/i],
  ['docs_news', /\b(discovery|national\s*geographic|nat\s*geo|history(\s*channel)?|animal\s*planet|smithsonian|love\s*nature|bbc|cnn|al\s*jazeera|bloomberg|cnbc|sky\s*news|france\s*24|dw(\s*(tv|news|english|deutsch))?|nhk\s*world|euronews|reuters|pbs)\b/i],
];

const TAG_CATEGORY_RULES = [
  ['football', /(f[uú]tbol|laliga|champions|premier)/i],
  ['f1', /(formula|f1|motogp|motorsport)/i],
  ['combat', /(ufc|boxing|combat|mma|wwe|fight)/i],
  ['sports', /sport/i],
  ['movies', /(movie|film|cinema|series|entertainment)/i],
  ['docs_news', /(documentary|\bdocs?\b|news|science|nature)/i],
];

export const PREFERRED_REGIONS = new Set(['EN', 'UK', 'TH', 'US']);

function extractRegionsFromText(text) {
  const regions = new Set();
  const str = String(text || '');

  // 1. Flag emojis
  for (const [flag, code] of Object.entries(FLAG_TO_REGION)) {
    if (str.includes(flag)) regions.add(code);
  }

  // 2. Bracketed or parenthesized tokens: [UK], (Germany), [ES/HD], (Italy)
  const bracketRe = /[\[\(]([^\]\)]{1,32})[\]\)]/g;
  let m;
  while ((m = bracketRe.exec(str)) !== null) {
    const inner = m[1].trim();
    const parts = inner.split(/[\s\/,|+-]+/).filter(Boolean);
    for (const part of parts) {
      const code = REGION_TOKEN_MAP[part.toLowerCase()];
      if (code) regions.add(code);
    }
  }

  // 3. Thai script implies TH region
  if (/[\u0E00-\u0E7F]/.test(str)) {
    regions.add('TH');
  }

  // 4. Trailing standalone country/language token (skip protected brands)
  if (!PROTECTED_REGION_BRAND_RE.test(str)) {
    const tokens = str.replace(/[\[\(][^\]\)]*[\]\)]/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (tokens.length >= 2) {
      const last = tokens[tokens.length - 1].replace(/[^a-zA-Z\u00C0-\u024F]/g, '').toLowerCase();
      if (REGION_TOKEN_MAP[last]) {
        regions.add(REGION_TOKEN_MAP[last]);
      }
    }
  }

  return [...regions];
}

/** Apply canonical network aliasing so equivalent feeds pool into one channel card */
function applyCanonicalAliases(name) {
  let out = name;

  // BT Sport / TNT/BT Sports 1..4 / Ultimate -> TNT Sports 1..4 / Ultimate
  out = out.replace(/^(?:tnt\s*\/\s*bt|bt)\s+sports?\s+([1-4]|ultimate)\b/i, (_, n) =>
    `TNT Sports ${/ultimate/i.test(n) ? 'Ultimate' : n}`
  );

  // TNT Sport N -> TNT Sports N
  out = out.replace(/^tnt\s+sport\b/i, 'TNT Sports');

  // Sky Sport (singular) -> Sky Sports (when followed by known sub-channel or digit)
  out = out.replace(
    /^sky\s+sport\s+(f1|main\s*event|premier\s*league|football|arena|action|cricket|golf|tennis|mix|news|motogp|top\s*event|pl|[1-9])\b/i,
    (_, sub) => `Sky Sports ${sub}`
  );

  // M+ / M. -> Movistar for marquee Spanish sports channels
  out = out.replace(
    /^m(?:\+|\.)\s*(la\s*liga|laliga|liga\s*de\s*campeones|champions|deportes|f1)\b/i,
    (_, sub) => {
      if (/^laliga$/i.test(sub)) return 'Movistar LaLiga';
      if (/^la\s*liga$/i.test(sub)) return 'Movistar LaLiga';
      if (/^f1$/i.test(sub)) return 'Movistar F1';
      return `Movistar ${sub}`;
    }
  );
  out = out.replace(/^movistar\s+la\s*liga\b/i, 'Movistar LaLiga');

  // DAZN1..4 -> DAZN 1..4; DAZN 1 Bar -> DAZN 1
  out = out.replace(/^dazn\s*([1-4])\s*(?:bar)?\b/i, (_, n) => `DAZN ${n}`);
  out = out.replace(/^dazn\s+la\s*liga\b/i, 'DAZN LaLiga');
  out = out.replace(/^dazn\s+f1\b/i, 'DAZN F1');

  // beIN Sports canonical casing & spacing (beIN Sports 1 / BeIN Sport 1 -> beIN SPORTS 1)
  out = out.replace(/^bein\s+sports?\s*(\d+|max|xtra)\b/i, (_, sub) =>
    `beIN SPORTS ${sub.toUpperCase()}`
  );
  out = out.replace(/^bein\s+sports?\b/i, 'beIN SPORTS');

  // Eurosport1/2 -> Eurosport 1/2
  out = out.replace(/^eurosport\s*([12])\b/i, (_, n) => `Eurosport ${n}`);

  // Premier Sport N -> Premier Sports N
  out = out.replace(/^premier\s+sport\s*(\d+)\b/i, (_, n) => `Premier Sports ${n}`);

  // Fox Sport N -> Fox Sports N
  out = out.replace(/^fox\s+sport\s*(\d+)\b/i, (_, n) => `Fox Sports ${n}`);

  // Apple TV F1 / F1 TV canonical pooling
  out = out.replace(/^apple\s*tv\+?\s*(?:f1|formula\s*1)\b/i, 'Apple TV F1');
  out = out.replace(/^apple\s*tv\+$/i, 'Apple TV+');
  out = out.replace(/^f1\s*tv(?:\s*(?:pro|premium))?\b/i, 'F1 TV');

  return out;
}

/** Strip noise tags, distributor spam, region markers & unify aliases to canonical channel name */
export function normalizeChannelName(raw) {
  let input = String(raw || '').trim();

  // Fix legacy M3U attribute bleed (e.g. 'like Gecko) Chrome/... group-title="Sports",DAZN 1')
  if (M3U_ATTR_BLEED_RE.test(input)) {
    input = input.replace(M3U_ATTR_BLEED_RE, '').trim();
  }

  const isBackup = /\bbackup\b/i.test(input);
  const tagMatches = input.match(QUALITY_TAG_RE) || [];
  const tags = [...new Set(tagMatches.map(normalizeQualityTag))];

  // Strip distributor spam, leading "Server N:" labels & short-hex distributor tags BEFORE extracting regions
  const withoutDist = input
    .replace(SERVER_PREFIX_RE, '')
    .replace(ARROW_DISTRIBUTOR_RE, '')
    .replace(PIPE_URL_OR_DIST_RE, '')
    .replace(RAW_URL_RE, '')
    .replace(DISTRIBUTOR_WORDS_RE, '')
    .replace(ENLACE_SUFFIX_RE, '')
    .replace(SHORT_HEX_DIST_SUFFIX_RE, '');

  const regions = extractRegionsFromText(withoutDist);

  // Strip bracketed/parenthesized metadata, emojis (incl. flags), and quality noise
  let cleaned = withoutDist
    .replace(/\[.*?\]|\(.*?\)/g, ' ')
    .replace(DECORATIVE_EMOJI_RE, ' ')
    .replace(/[*•·]+/g, ' ')
    .replace(NOISE_RE, ' ')
    .replace(/\s*[|/–—-]+\s*$/g, '')
    .replace(/^\s*[|/–—-]+\s*/g, '')
    .replace(/\s+\/\s+/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip trailing region/country word unless protected brand (e.g. "DAZN 1 Germany" -> "DAZN 1")
  if (cleaned && !PROTECTED_REGION_BRAND_RE.test(cleaned)) {
    const parts = cleaned.split(/\s+/);
    while (parts.length >= 2) {
      const lastClean = parts[parts.length - 1].replace(/[^a-zA-Z\u00C0-\u024F]/g, '').toLowerCase();
      if (REGION_TOKEN_MAP[lastClean]) {
        const candidate = parts.slice(0, -1).join(' ').trim();
        if (candidate.length >= 3 && !PROTECTED_REGION_BRAND_RE.test(cleaned)) {
          parts.pop();
          cleaned = candidate;
          continue;
        }
      }
      break;
    }
  }

  // Re-strip trailing separators after region removal
  cleaned = cleaned.replace(/\s*[|–—-]+\s*$/g, '').replace(/\s+/g, ' ').trim();

  // Apply canonical network aliases
  if (cleaned) {
    cleaned = applyCanonicalAliases(cleaned);
  }

  const canonical = cleaned || input;
  return { canonical, tags, regions, isBackup };
}

/** Generate search aliases for a channel (used by per-channel "Find More Backups") */
export function getSearchAliases(canonicalName) {
  const base = String(canonicalName || '').trim();
  if (!base) return [];
  const aliases = [base];
  const pushUnique = (val) => {
    const v = String(val || '').trim();
    if (v && !aliases.some(a => a.toLowerCase() === v.toLowerCase())) {
      aliases.push(v);
    }
  };

  if (/^tnt\s+sports\s+([1-4]|ultimate)\b/i.test(base)) {
    pushUnique(base.replace(/^tnt\s+sports/i, 'BT Sport'));
  } else if (/^bt\s+sports?\s+([1-4]|ultimate)\b/i.test(base)) {
    pushUnique(base.replace(/^bt\s+sports?/i, 'TNT Sports'));
  }

  if (/^sky\s+sports\b/i.test(base)) {
    pushUnique(base.replace(/^sky\s+sports/i, 'Sky Sport'));
    if (/^sky\s+sports\s+f1\b/i.test(base)) {
      pushUnique('Sky F1');
    }
  }

  if (/^apple\s+tv\s+f1\b/i.test(base)) {
    pushUnique('Apple TV');
    pushUnique('F1 4K');
  }

  if (/^f1\s+tv\b/i.test(base)) {
    pushUnique('F1TV');
    pushUnique('Formula 1');
  }

  if (/^dazn\s+f1\b/i.test(base)) {
    pushUnique('DAZN F1 4K');
  }

  if (/^movistar\s+/i.test(base)) {
    pushUnique(base.replace(/^movistar\s+/i, 'M+ '));
    pushUnique(base.replace(/^movistar\s+/i, 'M. '));
  }

  if (/^dazn\s+([1-4])\b/i.test(base)) {
    pushUnique(base.replace(/^dazn\s+([1-4])/i, 'DAZN$1'));
  }

  if (/^bein\s+sports\s+(\d+)\b/i.test(base)) {
    pushUnique(base.replace(/^bein\s+sports\s+(\d+)/i, 'beIN $1'));
  }

  return aliases.slice(0, 3);
}

const RESERVED_KEYS = new Set([
  'constructor',
  'prototype',
  '__proto__',
  'tostring',
  'valueof',
  'hasownproperty',
]);

/** Deterministic non-empty Unicode-safe channel key (prevents Cyrillic/CJK/Arabic collapsing into "") */
export function generateChannelKey(canonical, fallbackSeed = '') {
  const slug = String(canonical || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/(^-|-$)/g, '');

  if (slug) return RESERVED_KEYS.has(slug) ? `ch-${slug}` : slug;

  const seed = String(fallbackSeed || canonical || 'unknown');
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return `ch-${Math.abs(hash).toString(36)}`;
}

/** Deterministic regex categorization — first match wins (name rules first, then M3U tags) */
export function categorizeChannel(name, tags = []) {
  const text = String(name || '');
  for (const [cat, re] of CATEGORY_RULES) {
    if (re.test(text)) return cat;
  }
  const tagText = Array.isArray(tags) ? tags.filter(Boolean).join(' ') : String(tags || '');
  if (tagText) {
    for (const [cat, re] of TAG_CATEGORY_RULES) {
      if (re.test(tagText)) return cat;
    }
  }
  return 'international';
}

const FORBIDDEN_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Check if a StreamID matches preferred EN/UK/TH languages */
export function hasPreferredRegion(sid, preferredRegions = PREFERRED_REGIONS) {
  const regions = Array.isArray(sid?.regionTags) ? sid.regionTags : [];
  if (regions.some(r => preferredRegions.has(String(r).toUpperCase()))) return true;
  if (sid?.originalName && /[\u0E00-\u0E7F]/.test(sid.originalName)) return true;
  return false;
}

/** Check if a StreamID has a valid non-empty Ace Stream CID or HTTP(S) HLS URL */
export function isValidStreamEntry(sid) {
  if (!sid || typeof sid !== 'object') return false;
  const hasCid = typeof sid.cid === 'string' && sid.cid.trim().length > 0;
  const hasUrl = typeof sid.streamUrl === 'string' && /^https?:\/\//i.test(sid.streamUrl.trim());
  return hasCid || hasUrl;
}

/** Compute quality + framerate + bitrate bonus so 4K/UHD/HDR/60fps leads whenever healthy */
function computeQualityBonus(sid) {
  const qTags = Array.isArray(sid?.qualityTags) ? sid.qualityTags.map(normalizeQualityTag) : [];
  const orig = typeof sid?.originalName === 'string' ? sid.originalName : '';

  const has4k = qTags.some(t => /^(4K|UHD|2160[PI])$/i.test(t)) || /\b(4K|UHD|2160[pi])\b/i.test(orig);
  const hasHdr = qTags.some(t => /^(HDR|HDR10\+?|DV)$/i.test(t)) || /\b(HDR10\+?|HDR|DV|Dolby\s*Vision)\b/i.test(orig);
  const hasHfr = qTags.some(isHighFrameRateTag) || HIGH_FPS_TEXT_RE.test(orig);
  const hasFhd = qTags.some(t => /^(FHD|1080[PI])$/i.test(t)) || /\b(FHD|1080[pi])\b/i.test(orig);
  const hasHd = qTags.some(t => /^(HD|720P)$/i.test(t)) || /\b(HD|720p)\b/i.test(orig);
  const hasSd = qTags.some(t => /^(576P|480P|SD)$/i.test(t)) || /\b(576p|480p|sd)\b/i.test(orig);

  let bonus = 0;
  if (has4k) bonus += 24;
  else if (hasFhd) bonus += 10;
  else if (hasHd) bonus += 4;
  else if (hasSd) bonus -= 10;

  if (hasHdr) bonus += 6;
  if (hasHfr) bonus += 6;

  if (typeof sid?.bitrateKbps === 'number') {
    if (sid.bitrateKbps >= 8000) bonus += 10;
    else if (sid.bitrateKbps >= 4000) bonus += 6;
    else if (sid.bitrateKbps >= 2500) bonus += 3;
  }

  return bonus;
}

/**
 * Compute a deterministic ranking key for ordering streams inside a channel:
 *   1. Pinned streams always first
 *   2. Health bucket: smooth (3) > fresh untested (2) > unstable (1) > repeated-fail untested (0.5) > dead (0)
 *   3. Within bucket: 4K/UHD/HDR/60fps/bitrate quality first, with EN/UK/US/TH region as secondary tie-breaker
 */
export function computeStreamRank(sid, nowMs = Date.now(), preferredRegions = PREFERRED_REGIONS) {
  if (!isValidStreamEntry(sid)) {
    return { isPinned: 0, healthBucket: -1, subScore: -1000 };
  }

  const isPinned = sid?.isPinned ? 1 : 0;
  const rating = sid?.lastProbe?.rating || 'untested';
  const failCount = typeof sid?.failCount === 'number' ? sid.failCount : 0;
  const isPreferredLang = hasPreferredRegion(sid, preferredRegions);
  const qualityBonus = computeQualityBonus(sid);

  let healthBucket = 2; // untested default
  if (rating === 'smooth') healthBucket = 3;
  else if (rating === 'unstable') healthBucket = 1;
  else if (rating === 'dead') healthBucket = 0;
  else if (failCount >= 2) healthBucket = 0.5;

  let subScore = 0;
  if (rating === 'smooth' || rating === 'unstable') {
    const baseScore = typeof sid?.lastProbe?.score === 'number' ? sid.lastProbe.score : 0;
    subScore = baseScore + qualityBonus + (isPreferredLang ? 8 : 0);
  } else if (rating === 'dead') {
    const baseScore = typeof sid?.lastProbe?.score === 'number' ? sid.lastProbe.score : 0;
    subScore = baseScore - failCount * 5;
  } else {
    // Untested heuristic ranking: 4K/UHD/HDR/bitrate + availability + multi-source + protocol + language + freshness - failures
    const avail = typeof sid?.availability === 'number' ? Math.max(0, Math.min(1, sid.availability)) : 0.5;
    subScore += avail * 20;
    const srcCount = Array.isArray(sid?.sources) ? sid.sources.length : 0;
    if (srcCount > 1) subScore += Math.min(12, (srcCount - 1) * 6);

    // For untested mixed pools, prefer Ace Stream slightly over flaky public IPTV HLS (probed 'smooth' HLS still wins via healthBucket)
    const isHls = sid?.protocol === 'hls' || (!sid?.cid && Boolean(sid?.streamUrl));
    if (!isHls) subScore += 6;

    const regions = Array.isArray(sid?.regionTags) ? sid.regionTags.map(r => String(r).toUpperCase()) : [];
    const hasCorePreferred =
      regions.some(r => r === 'UK' || r === 'EN' || r === 'TH') ||
      Boolean(sid?.originalName && /[\u0E00-\u0E7F]/.test(sid.originalName));
    if (hasCorePreferred) subScore += 10;
    else if (isPreferredLang) subScore += 6;

    subScore += qualityBonus;

    if (sid?.lastSeenAt) {
      const seenMs = Date.parse(sid.lastSeenAt);
      if (Number.isFinite(seenMs)) {
        const ageHours = Math.max(0, (nowMs - seenMs) / 3_600_000);
        if (ageHours <= 24) subScore += 6;
        else if (ageHours <= 72) subScore += 3;
      }
    }

    subScore -= failCount * 15;
  }

  return { isPinned, healthBucket, subScore };
}

/**
 * Deterministically sort StreamIDs best-first and ensure exactly one isPrimary (at index 0).
 * Preserves any user-pinned stream at index 0.
 */
export function rankStreamIds(ids, options = {}) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const validIds = ids.filter(isValidStreamEntry);
  if (validIds.length === 0) return [];
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const preferredRegions = options.preferredRegions || PREFERRED_REGIONS;

  const decorated = validIds.map((sid, originalIdx) => ({
    sid,
    originalIdx,
    rank: computeStreamRank(sid, nowMs, preferredRegions),
  }));

  decorated.sort((a, b) => {
    if (b.rank.isPinned !== a.rank.isPinned) return b.rank.isPinned - a.rank.isPinned;
    if (b.rank.healthBucket !== a.rank.healthBucket) return b.rank.healthBucket - a.rank.healthBucket;
    if (b.rank.subScore !== a.rank.subScore) return b.rank.subScore - a.rank.subScore;
    return a.originalIdx - b.originalIdx;
  });

  return decorated.map((item, idx) => ({
    ...item.sid,
    isPrimary: idx === 0,
  }));
}

/** Classify a channel into tier: 'S' | 'A' | 'B' | 'junk' and compute curationScore (0–100). */
export function curateChannel(channel) {
  const name = typeof channel?.canonicalName === 'string' ? channel.canonicalName.trim() : '';
  const ids = Array.isArray(channel?.ids)
    ? channel.ids.filter(i => i && typeof i === 'object' && !Array.isArray(i))
    : [];
  const sampledOrigNames = ids
    .slice(0, 3)
    .map(i => (typeof i.originalName === 'string' ? i.originalName.trim() : ''))
    .filter(Boolean);
  const sampleNames = [name, ...sampledOrigNames].filter(Boolean);
  const combined = sampleNames.join(' ');

  const allSampledIdsJunk =
    sampledOrigNames.length > 0 && sampledOrigNames.every(orig => HARD_JUNK_RE.test(orig));
  if (!name || name.length < 2 || HARD_JUNK_RE.test(name) || allSampledIdsJunk) {
    return { tier: 'junk', curationScore: 0 };
  }

  const availVals = ids.map(i => i.availability).filter(v => typeof v === 'number');
  if (availVals.length > 0 && Math.max(...availVals) < 0.2) {
    return { tier: 'junk', curationScore: 5 };
  }

  let tier;
  if (isEventTitledChannel(name)) {
    // Keep match-specific daily streams as Tier B: hidden from default S+A permanent TV grid,
    // yet preserved in library for exact team-vs-team schedule auto-linking.
    tier = 'B';
  } else if (TIER_S_RE.some(re => re.test(name) || re.test(combined))) {
    tier = 'S';
  } else if (TIER_A_RE.some(re => re.test(name) || re.test(combined))) {
    tier = 'A';
  } else if (NON_TARGET_SCRIPT_RE.test(name) || SOFT_JUNK_RE.test(name)) {
    return { tier: 'junk', curationScore: 5 };
  } else {
    const idTags = ids.flatMap(i => (Array.isArray(i.tags) ? i.tags : [])).join(' ');
    const effectiveCategory = channel?.manualCategory || channel?.category;
    const isTierBCategory =
      effectiveCategory === 'combat' ||
      effectiveCategory === 'movies' ||
      effectiveCategory === 'docs_news' ||
      effectiveCategory === 'sports';
    if (TIER_B_CONTENT_RE.test(name) || isTierBCategory || (idTags && TIER_B_TAG_RE.test(idTags))) {
      tier = 'B';
    } else {
      return { tier: 'junk', curationScore: 10 };
    }
  }

  let score = tier === 'S' ? 60 : tier === 'A' ? 42 : 24;

  const hasUltraHd = ids.some(isUltraHdStream);
  const hasHiRes = ids.some(id =>
    (Array.isArray(id.qualityTags) ? id.qualityTags : []).some(t =>
      typeof t === 'string' && /^(FHD|1080[PI]|4K|UHD|2160[PI]|50FPS|60FPS|HDR|HDR10\+?|DV)$/i.test(t)
    ) ||
    /\b(FHD|1080[pi]|4K|UHD|2160[pi]|50fps|60fps|HDR|HDR10\+?|Dolby\s*Vision)\b/i.test(
      typeof id.originalName === 'string' ? id.originalName : ''
    )
  );
  if (hasUltraHd) score += 14;
  else if (hasHiRes) score += 10;

  const sourceCount = new Set(ids.flatMap(id => (Array.isArray(id.sources) ? id.sources : []))).size;
  if (sourceCount > 1) score += 15;

  const backupCount = Math.max(0, ids.length - 1);
  score += Math.min(20, backupCount * 5);

  if (availVals.length > 0 && Math.max(...availVals) >= 0.7) {
    score += 15;
  }

  const primary = ids.find(i => i.isPrimary) || ids[0];
  const rating = primary?.lastProbe?.rating;
  if (rating === 'smooth') score += 10;
  else if (rating === 'dead') score = Math.max(0, score - 25);

  return {
    tier,
    curationScore: Math.max(0, Math.min(100, Math.round(score))),
  };
}

/** Apply curation metadata (`category`, `tier`, `curationScore`) to every channel in a channels map. */
export function curateChannelMap(channels, { purgeJunk = false } = {}) {
  const out = {};
  const stats = { total: 0, S: 0, A: 0, B: 0, junk: 0, purged: 0 };

  if (!channels || typeof channels !== 'object' || Array.isArray(channels)) {
    return { channels: out, stats };
  }

  for (const [key, ch] of Object.entries(channels)) {
    if (!key || FORBIDDEN_MAP_KEYS.has(key) || !ch || typeof ch !== 'object' || Array.isArray(ch)) {
      continue;
    }
    stats.total++;
    const safeIds = Array.isArray(ch.ids)
      ? ch.ids.filter(i => i && typeof i === 'object' && !Array.isArray(i))
      : [];
    const tags = safeIds.flatMap(i => (Array.isArray(i.tags) ? i.tags : []));
    const category = ch.manualCategory || categorizeChannel(ch.canonicalName, tags);
    const { tier, curationScore } = curateChannel({ ...ch, ids: safeIds, category });
    stats[tier]++;

    if (purgeJunk && tier === 'junk') {
      stats.purged++;
      continue;
    }

    out[key] = {
      ...ch,
      ids: safeIds,
      category,
      tier,
      curationScore,
    };
  }

  return { channels: out, stats };
}
