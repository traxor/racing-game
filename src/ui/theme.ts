// TS mirror of src/ui/theme.css for code that cannot read CSS variables (Babylon GUI, canvas drawing). Keep the two in step.

export const FONT_DISPLAY = '"Saira Stencil One", "Saira Condensed", "Arial Narrow", system-ui, sans-serif';
export const FONT_UI = '"Saira Condensed", "Arial Narrow", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** The faces (family + weight) the HUD draws with; `document.fonts.load` them before the first GUI draw. */
export const HUD_FONT_FACES = [
  '400 1em "Saira Stencil One"',
  '600 1em "Saira Condensed"',
  '700 1em "Saira Condensed"',
  '800 1em "Saira Condensed"',
];

export const COLORS = {
  bg0: "#070b12",
  bg1: "#0e1624",
  ink: "#eef3fb",
  inkDim: "#93a2b8",
  accent: "#ff5a2b",
  accent2: "#ffb224",
  cyan: "#38d1ff",
  ok: "#5be28b",
  warn: "#ffb224",
  bad: "#ff5a6b",
} as const;

export const GAME_NAME = "Lane War";
/** Subtitle, shown under the wordmark and after a colon in full titles. */
export const GAME_TAGLINE = "Hostile Overtake";
export const GAME_FULL_TITLE = `${GAME_NAME}: ${GAME_TAGLINE}`;
