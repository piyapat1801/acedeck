/* ── Quality Badge Sorting & Highlight Styling (4K / UHD / HDR / High-FPS) ── */

import { isHighFrameRateTag, isUltraHdQualityTag } from '../../../shared/channel-rules.mjs';

const QUALITY_TAG_PRIORITY = (tag: string): number => {
  const upper = tag.toUpperCase();
  if (/^(4K|UHD|2160P)$/.test(upper)) return 0;
  if (/^(DV|HDR10\+?|HDR)$/.test(upper)) return 1;
  if (/^(60FPS|50FPS)$/.test(upper)) return 2;
  if (/^(FHD|1080P)$/.test(upper)) return 3;
  if (/^(HEVC)$/.test(upper)) return 4;
  if (/^(HD|720P)$/.test(upper)) return 5;
  return 6;
};

/** Sort quality tags so 4K / UHD / HDR / 50-60FPS always surface first */
export function selectTopQualityTags(tags: string[] | undefined, maxCount = 3): string[] {
  if (!Array.isArray(tags) || tags.length === 0) return [];
  const unique = [...new Set(tags.filter(Boolean))];
  unique.sort((a, b) => QUALITY_TAG_PRIORITY(a) - QUALITY_TAG_PRIORITY(b));
  return unique.slice(0, maxCount);
}

/** Return badge variant + visual highlight classes for ultra-HD & high-FPS tags */
export function getQualityBadgeStyle(tag: string): {
  variant: 'outline' | 'secondary';
  className: string;
} {
  if (isUltraHdQualityTag(tag)) {
    return {
      variant: 'outline',
      className: 'border-amber-500/45 bg-amber-500/15 font-mono font-semibold text-amber-300',
    };
  }
  if (isHighFrameRateTag(tag)) {
    return {
      variant: 'outline',
      className: 'border-sky-500/35 bg-sky-500/10 font-mono text-sky-300',
    };
  }
  return {
    variant: 'secondary',
    className: 'font-mono',
  };
}
