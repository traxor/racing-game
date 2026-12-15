// Hazard icons of the map cards (v31 WP14): small inline SVGs, 24 x 24, drawn in `currentColor` (the rail colours them
// with the --tf-* tokens), outline style with a filled accent. Inner markup only; raceSetupView wraps it in an <svg>.
import type { MapHazard } from "./mapCard";

const S = `fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"`;

export const HAZARD_ICON_INNER: Readonly<Record<MapHazard, string>> = {
  // a locomotive front on two rails
  train: `<g ${S}><rect x="6" y="3.5" width="12" height="12" rx="3"/><path d="M6 10h12"/><path d="M5 21l2.5-5.5M19 21l-2.5-5.5M9 21h6"/></g><circle cx="9.5" cy="13" r="1.1" fill="currentColor"/><circle cx="14.5" cy="13" r="1.1" fill="currentColor"/>`,
  // a plane seen from above
  aircraft: `<path d="M12 2.5c1 0 1.6 1 1.6 2.4v4.6l7.4 4.4v2.1l-7.4-2.2v4.3l2.2 1.6v1.8L12 20.4l-3.8 1.1v-1.8l2.2-1.6v-4.3L3 15.4v-2.1l7.4-4.4V4.9C10.4 3.5 11 2.5 12 2.5z" fill="currentColor"/>`,
  // a cloud with rain
  rain: `<g ${S}><path d="M7 14.5a4.2 4.2 0 0 1-.4-8.3 5.3 5.3 0 0 1 10.2 1.2 3.6 3.6 0 0 1 .2 7.1H7z"/><path d="M8.5 18l-1 2.5M12.5 18l-1 2.5M16.5 18l-1 2.5"/></g>`,
  // boulders falling from a cliff edge
  rockfall: `<path d="M2 3h8v2.5H4.5V8H2z" fill="currentColor"/><g ${S}><path d="M10.5 8.5l3-1.8 3.7 1.6 1 3.6-2.8 2.9-3.9-.6-1.6-3z"/><path d="M5.5 15.5l2.5-1.2 2.2 1.8-.3 3-3 .8-1.8-2.2z"/><path d="M15.5 17l2.7-.8 2.4 1.9-.8 2.7-3 .4-1.3-2.2z"/></g>`,
  // a kicker ramp with a gap and the arc over it
  jump: `<g ${S}><path d="M2.5 19.5h5.5l3.5-5.5"/><path d="M16.5 19.5h5"/><path d="M9 11.5c2-4.3 7-4.3 9.5 0" stroke-dasharray="1.6 2.4"/></g><path d="M18.6 8.5l.9 3.5-3.4-.7z" fill="currentColor"/>`,
  // a gantry crane carrying a container
  crane: `<g ${S}><path d="M3.5 21V6.5h17V21"/><path d="M3.5 6.5h17"/><path d="M12 6.5v5"/></g><rect x="8.5" y="11.5" width="7" height="4.5" rx="0.8" fill="currentColor"/>`,
  // a bridge with raised leaves
  bascule: `<g ${S}><path d="M2.5 19.5h5.5M16 19.5h5.5"/><path d="M8 19.5l-1.5-9M16 19.5l1.5-9"/><path d="M6.5 10.5l2.3-5.5M17.5 10.5l-2.3-5.5"/><path d="M2.5 22.5c2-1 3-1 4.5 0s2.8 1 4.5 0 2.8-1 4.5 0 2.8 1 4.5 0" stroke-width="1.4"/></g>`,
  // a road that forks
  branches: `<g ${S}><path d="M12 21v-7"/><path d="M12 14c0-3-5-4-5-8"/><path d="M12 14c0-3 5-4 5-8"/><path d="M4.5 8.2L7 5.5l2.4 2.7M14.6 8.2L17 5.5l2.4 2.7"/></g>`,
};

/** The full <svg> markup of a hazard icon (for tests and string renderers; the view builds DOM from the inner markup). */
export function hazardIconSvg(kind: MapHazard): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">${HAZARD_ICON_INNER[kind]}</svg>`;
}
