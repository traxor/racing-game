// Kill feed glyphs for the wrecks that are not a weapon (race/killFeed.ts ENV_KILL_CAUSES): flat light silhouettes in the
// Counter-Strike feed style (the weapon lines use the item artwork). 64x64, no ids (several copies can sit on one page).
import type { EnvKillCause } from "../../../race/killFeed";

const svg = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="#eef3fb" stroke="none">${body}</svg>`;

/** A low car side view (nose right), reused by several glyphs. */
const CAR = (x: number, y: number, s = 1): string =>
  `<g transform="translate(${x} ${y}) scale(${s})"><path d="M2 14 L4 8 L14 7 L20 2 L34 2 L41 7 L50 8 L52 14 Z"/>` +
  `<circle cx="14" cy="15" r="4.2"/><circle cx="41" cy="15" r="4.2"/></g>`;

export const KILL_CAUSE_ICONS: Record<EnvKillCause, string> = {
  // the car's nose into a wall, with an impact star
  crash: svg(
    `${CAR(2, 26)}<rect x="58" y="14" width="5" height="40" rx="1"/>` +
      `<path d="M50 20 L53 27 L60 25 L55 31 L60 37 L53 35 L50 42 L48 35 L41 37 L46 31 L41 25 L48 27 Z" fill="#ffb224"/>`,
  ),
  // the roof going under the waves
  water: svg(
    `<path d="M14 30 L20 22 L42 22 L50 30 Z"/>` +
      `<path d="M2 36 Q9 30 16 36 T30 36 T44 36 T58 36 L62 36 L62 41 Q55 35 48 41 T34 41 T20 41 T6 41 L2 41 Z"/>` +
      `<path d="M2 48 Q9 42 16 48 T30 48 T44 48 T58 48 L62 48 L62 53 Q55 47 48 53 T34 53 T20 53 T6 53 L2 53 Z" opacity="0.7"/>`,
  ),
  // a hole in the ice with cracks, the car's rear sticking out
  ice: svg(
    `<ellipse cx="32" cy="44" rx="26" ry="10" fill="none" stroke="#eef3fb" stroke-width="3"/>` +
      `<path d="M6 44 L0 40 M58 44 L64 48 M20 35 L16 28 M44 35 L50 29 M32 54 L30 62" stroke="#eef3fb" stroke-width="2.5" fill="none"/>` +
      `<path d="M24 46 L22 20 L30 14 L38 16 L40 46 Z"/><circle cx="31" cy="20" r="3" fill="#ff5a6b"/>`,
  ),
  // over the edge of a gap
  fall: svg(
    `<path d="M0 30 L26 30 L26 64 L0 64 Z"/><path d="M48 40 L64 40 L64 64 L48 64 Z" opacity="0.6"/>` +
      `<g transform="rotate(40 34 20)">${CAR(18, 10, 0.6)}</g>` +
      `<path d="M37 40 L37 56 M31 50 L37 57 L43 50" stroke="#eef3fb" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),
  // a locomotive, head on
  train: svg(
    `<path d="M14 6 L50 6 Q56 6 56 12 L56 48 L8 48 L8 12 Q8 6 14 6 Z"/>` +
      `<rect x="14" y="12" width="36" height="14" rx="2" fill="#18202c"/>` +
      `<circle cx="18" cy="38" r="4" fill="#ffd46b"/><circle cx="46" cy="38" r="4" fill="#ffd46b"/>` +
      `<path d="M6 52 L58 52 L62 58 L2 58 Z"/><path d="M14 48 L8 58 M50 48 L56 58" stroke="#eef3fb" stroke-width="3"/>`,
  ),
  // an airliner, top view
  aircraft: svg(
    `<path d="M32 2 Q36 2 36 10 L36 24 L62 38 L62 44 L36 36 L35 52 L44 58 L44 62 L32 59 L20 62 L20 58 L29 52 L28 36 L2 44 L2 38 L28 24 L28 10 Q28 2 32 2 Z"/>`,
  ),
  // the two leaves of a bascule bridge, raised
  bridge: svg(
    `<path d="M2 50 L22 50 L22 62 L2 62 Z M42 50 L62 50 L62 62 L42 62 Z"/>` +
      `<path d="M18 50 L24 50 L30 14 L25 13 Z"/><path d="M46 50 L40 50 L34 14 L39 13 Z"/>` +
      `<path d="M2 36 Q16 30 22 40 M62 36 Q48 30 42 40" stroke="#eef3fb" stroke-width="2.5" fill="none"/>`,
  ),
  // a crane's container dropping
  container: svg(
    `<path d="M30 0 L34 0 L34 14 L30 14 Z"/><path d="M14 14 L50 14 L54 20 L10 20 Z"/>` +
      `<path d="M8 24 L56 24 L56 46 L8 46 Z"/>` +
      `<path d="M16 28 L16 42 M24 28 L24 42 M32 28 L32 42 M40 28 L40 42 M48 28 L48 42" stroke="#18202c" stroke-width="2.5"/>` +
      `<path d="M12 52 L12 62 M32 52 L32 62 M52 52 L52 62" stroke="#eef3fb" stroke-width="3" stroke-linecap="round" opacity="0.6"/>`,
  ),
  // boulders coming down
  rockfall: svg(
    `<path d="M10 30 L22 22 L34 26 L36 40 L24 48 L10 42 Z"/>` +
      `<path d="M38 8 L50 4 L60 12 L56 24 L44 24 Z"/><path d="M40 42 L52 38 L60 48 L54 60 L40 58 Z"/>` +
      `<path d="M14 6 L20 16 M28 2 L32 12 M4 18 L10 24" stroke="#eef3fb" stroke-width="2.5" stroke-linecap="round" opacity="0.6"/>`,
  ),
  // a hazard sign: any other world event
  world: svg(
    `<path d="M32 4 L62 58 L2 58 Z"/><rect x="29" y="22" width="6" height="20" rx="2" fill="#18202c"/>` +
      `<circle cx="32" cy="49" r="3.5" fill="#18202c"/>`,
  ),
  // nothing better known: a burst
  wreck: svg(
    `<path d="M32 2 L38 20 L56 10 L46 28 L62 34 L44 40 L52 58 L34 46 L26 62 L24 44 L6 50 L18 34 L2 24 L22 22 L18 6 Z" fill="#ff8a2a"/>` +
      `<path d="M32 18 L36 28 L46 26 L40 34 L46 42 L36 40 L32 48 L28 40 L18 42 L24 34 L18 26 L28 28 Z" fill="#ffe2a0"/>`,
  ),
};

const urls = new Map<EnvKillCause, string>();

/** The glyph of an environmental cause as a data URL (an <img> source). Cached; no DOM needed. */
export function killCauseIconUrl(c: EnvKillCause): string {
  let u = urls.get(c);
  if (!u) {
    u = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(KILL_CAUSE_ICONS[c]);
    urls.set(c, u);
  }
  return u;
}
