// Grapple icons (v23): the item (a bumper-mounted launcher, a taut cable and a three-prong hook) and the three mode glyphs the
// front slot shows (D2: what a press would do right now): harpoon (a car at the end of the line), anchor (a post / anchor mark),
// miss (the icon dimmed and struck through). All 128 x 128 inline SVG strings; the ids carry the `ic-gr-` prefix.
const DEFS = `<defs>
<filter id="ic-gr-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<linearGradient id="ic-gr-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9aa3ad"/><stop offset="0.5" stop-color="#5d656e"/><stop offset="1" stop-color="#2a2f35"/></linearGradient>
<linearGradient id="ic-gr-hook" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e9edf1"/><stop offset="1" stop-color="#7d868f"/></linearGradient>
</defs>`;

/** The launcher, the cable and the hook head. */
const HOOK = `<ellipse cx="44" cy="116" rx="34" ry="5" fill="#000" opacity="0.5" filter="url(#ic-gr-blur)"/>
<path d="M14 92 H58 V108 H14Z" fill="url(#ic-gr-body)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M40 92 L74 70 L82 82 L52 104Z" fill="url(#ic-gr-body)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<ellipse cx="78" cy="76" rx="6" ry="9" transform="rotate(35 78 76)" fill="#14171b" stroke="#0d1117" stroke-width="2"/>
<path d="M20 98 H52" stroke="#fff" stroke-width="2" opacity="0.35"/>
<path d="M80 74 C96 58 90 40 104 28" fill="none" stroke="#cfd5dc" stroke-width="3.4" stroke-linecap="round"/>
<path d="M80 74 C96 58 90 40 104 28" fill="none" stroke="#0d1117" stroke-width="1" stroke-dasharray="3 4" opacity="0.6"/>
<path d="M102 30 L110 18 M104 34 L120 28 M100 34 L104 48" stroke="#0d1117" stroke-width="7" stroke-linecap="round"/>
<path d="M102 30 L110 18 M104 34 L120 28 M100 34 L104 48" stroke="url(#ic-gr-hook)" stroke-width="4" stroke-linecap="round"/>
<circle cx="103" cy="31" r="5.4" fill="url(#ic-gr-hook)" stroke="#0d1117" stroke-width="2"/>`;

const svg = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">${DEFS}${body}</svg>`;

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

/** The item icon, mode-less (the slot before the first probe, the touch button, the tutorial). */
export const GRAPPLE_SVG = svg(HOOK);

/** What the front slot draws for each mode. */
export const GRAPPLE_MODE_SVG = {
  harpoon: svg(`${HOOK}${BADGE(CAR_GLYPH, "#8ff0b8")}`),
  anchor: svg(`${HOOK}${BADGE(ANCHOR_GLYPH, "#ffd36a")}`),
  miss: svg(`<g opacity="0.45">${HOOK}</g>${BADGE(MISS_GLYPH, "#ff6a5a")}`),
} as const;
