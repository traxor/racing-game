// The Grapple's three mode glyphs, shown by the front slot (what a press would do right now): harpoon (a car at the end of the
// line), anchor (a post / anchor mark), miss (the icon dimmed and struck through). 128 x 128 inline SVG strings.
import { glyphBody, wrapSvg } from "./glyphs";

const BADGE = (glyph: string, ring: string): string =>
  `<circle cx="96" cy="96" r="25" fill="#0b1118" fill-opacity="0.82" stroke="${ring}" stroke-width="3.5"/>${glyph}`;

/** A car seen from above (the harpoon target). */
const CAR_GLYPH = `<rect x="86" y="80" width="20" height="32" rx="7" fill="#8ff0b8" stroke="#0d1117" stroke-width="1.6"/>
<rect x="89.5" y="86" width="13" height="7" rx="2" fill="#0d1117" opacity="0.8"/><rect x="89.5" y="100" width="13" height="6" rx="2" fill="#0d1117" opacity="0.8"/>
<path d="M82 88 H86 M82 104 H86 M106 88 H110 M106 104 H110" stroke="#cfd5dc" stroke-width="3" stroke-linecap="round"/>`;

/** An anchor mark (the swing). */
const ANCHOR_GLYPH = `<g fill="none" stroke="#ffd36a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">
<circle cx="96" cy="81" r="4.4"/><path d="M96 86 V111"/><path d="M87 92 H105"/><path d="M84 102 C86 112 106 112 108 102"/></g>`;

/** A cross (nothing to hook: the bolt would miss). */
const MISS_GLYPH = `<path d="M85 85 L107 107 M107 85 L85 107" stroke="#ff6a5a" stroke-width="5" stroke-linecap="round"/>`;

const HOOK = glyphBody("grapple");

/** What the front slot draws for each mode. */
export const GRAPPLE_MODE_SVG = {
  harpoon: wrapSvg(`${HOOK}${BADGE(CAR_GLYPH, "#8ff0b8")}`),
  anchor: wrapSvg(`${HOOK}${BADGE(ANCHOR_GLYPH, "#ffd36a")}`),
  miss: wrapSvg(`<g opacity="0.45">${HOOK}</g>${BADGE(MISS_GLYPH, "#ff6a5a")}`),
} as const;
