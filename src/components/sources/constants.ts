/* ── Shared Source Type Labels & Constants ── */

import type { Source } from '@/types';

export const TYPE_LABELS: Record<Source['type'], string> = {
  m3u: 'M3U/HLS',
  json: 'JSON',
  html: 'HTML',
  search: 'Search',
  'acestream-api': 'ACE API',
};
