// Styles of the tutorial overlay (injected once by TutorialOverlay; a string so the module stays importable from Node).
// Stacking: the touch overlay is z-index 5, this is 6 (above the HUD canvas and the touch buttons, like the scoreboard),
// the menu / pause screen is 10. The root takes no pointer events (the touch buttons under the dim layer stay usable: the
// freeze waits for their press); only a confirm card takes taps.
export const TUTORIAL_OVERLAY_CSS = `
.tut-root {
  position: fixed; inset: 0; z-index: 6; pointer-events: none; user-select: none; -webkit-user-select: none;
  -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; color: var(--tf-ink, #eef3fb);
  font: 600 19px / 1.3 var(--tf-font-ui, "Saira Condensed", "Arial Narrow", system-ui, sans-serif); font-variant-numeric: tabular-nums;
  --tut-accent: var(--tf-accent-2, #ffb224); --tut-accent2: var(--tf-accent, #ff5a2b); --tut-ok: var(--tf-ok, #5be28b);
  --tut-safe-l: env(safe-area-inset-left, 0px); --tut-safe-r: env(safe-area-inset-right, 0px);
  --tut-safe-t: env(safe-area-inset-top, 0px); --tut-safe-b: env(safe-area-inset-bottom, 0px);
}
.tut-root *, .tut-root *::before, .tut-root *::after { box-sizing: border-box; }
.tut-root[hidden], .tut-root [hidden] { display: none !important; }
.tut-dim { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; }
.tut-spotlayer { position: absolute; inset: 0; opacity: 0; }
.tut-ring { position: absolute; border: 3px solid #fff; border-radius: 14px; animation: tut-ring-pulse 1000ms ease-in-out infinite; }
@keyframes tut-ring-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(255, 255, 255, 0.7), 0 0 14px 2px rgba(255, 178, 36, 0.6); } 50% { box-shadow: 0 0 0 14px rgba(255, 255, 255, 0), 0 0 14px 2px rgba(255, 178, 36, 0.2); } }
.tut-arrows { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.tut-arrow-path { fill: none; stroke: #fff; stroke-width: 3; stroke-linecap: round; stroke-dasharray: 2 8; }
.tut-arrow-head { fill: #fff; }

.tut-card { position: absolute; left: 50%; bottom: calc(max(5vh, 28px) + var(--tut-safe-b)); transform: translateX(-50%); width: min(520px, calc(100vw - 32px));
  padding: 16px 22px 14px; border-radius: var(--tf-radius-l, 0.6em); background: var(--tf-glass-strong, rgba(12, 18, 30, 0.9)); border: 1px solid var(--tf-line, rgba(255, 255, 255, 0.1));
  box-shadow: 0 8px 40px rgba(0, 0, 0, 0.55); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); opacity: 0; }
.tut-card.tut-tap { pointer-events: auto; cursor: pointer; }
.tut-card.tut-pos-raised { bottom: auto; top: 22%; }
.tut-chapter { font-size: 0.72em; letter-spacing: 0.16em; color: var(--tut-accent); font-weight: 700; text-transform: uppercase; }
.tut-title { margin-top: 2px; font: 400 1.5em / 1.1 var(--tf-font-display, "Saira Stencil One", "Saira Condensed", system-ui, sans-serif); letter-spacing: 0.03em; text-transform: uppercase; }
.tut-body { margin-top: 6px; font-size: 1.05em; color: #d9e2ef; }
.tut-prompts { margin-top: 12px; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 10px; min-height: 8px; transition: opacity 160ms; }
.tut-prompts:empty { display: none; }
.tut-footer { margin-top: 8px; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 6px; opacity: 0.85; font-size: 0.85em; }
.tut-footer:empty { display: none; }
.tut-wait .tut-footer { opacity: 0.35; }
.tut-obj-prompt { display: inline-flex; align-items: center; gap: 6px; padding-left: 10px; border-left: 1px solid rgba(255, 255, 255, 0.3); }
.tut-obj-prompt[hidden] { display: none; }
.tut-obj-prompt .tut-word { font-size: 0.95em; }
.tut-obj-prompt.tut-remind .tut-glyph { animation: tut-glyph-pulse 900ms ease-in-out infinite; }
.tut-obj-prompt.tut-remind .tut-word { color: var(--tut-accent); }
@keyframes tut-glyph-pulse { 0%, 100% { transform: scale(1); filter: none; } 50% { transform: scale(1.15); filter: drop-shadow(0 0 8px rgba(255, 178, 36, 0.95)) brightness(1.2); } }
.tut-wait .tut-prompts { opacity: 0.4; }
.tut-glyph { display: block; transition: transform 70ms, filter 70ms; }
.tut-glyph.tut-pressed { transform: scale(0.9) translateY(2px); filter: drop-shadow(0 0 8px rgba(255, 255, 255, 0.95)) brightness(1.15); }
.tut-word { font-size: 1.05em; font-weight: 700; color: #c7d0dc; }
.tut-joiner { font-size: 0.95em; font-weight: 800; color: #8a96a8; letter-spacing: 0.06em; }
/* two keycaps of one pair ([A][D]) sit close together: the empty joiner cancels most of the row gap */
.tut-pair { width: 0; margin: 0 -6px 0 -6px; }
.tut-hold { display: inline-block; padding: 1px 10px; border-radius: 999px; border: 1.5px solid var(--tut-accent); color: var(--tut-accent); font-weight: 800; font-size: 0.85em; letter-spacing: 0.1em; }
.tut-tapline { color: var(--tut-accent); font-weight: 800; letter-spacing: 0.04em; animation: tut-blink 1400ms ease-in-out infinite; }
@keyframes tut-blink { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }

/* touch: a side card away from the spotlit control, text >= 16 px */
.tut-touch .tut-card { top: 50%; bottom: auto; transform: translateY(-50%); width: min(46vw, 420px); padding: 12px 16px 12px; left: auto; right: auto; }
.tut-touch .tut-card.tut-pos-left { left: calc(16px + var(--tut-safe-l)); }
.tut-touch .tut-card.tut-pos-right { right: calc(16px + var(--tut-safe-r)); }
.tut-touch .tut-card.tut-pos-center { left: 50%; transform: translate(-50%, -50%); top: 42%; }
.tut-touch .tut-title { font-size: 1.25em; }
.tut-touch .tut-body { font-size: 1em; line-height: 1.25; }

/* objective strip + hint toast */
.tut-objective { position: absolute; left: 50%; top: calc(5.5vh + var(--tut-safe-t)); transform: translateX(-50%); display: none; align-items: center; gap: 10px;
  max-width: calc(100vw - 32px); padding: 6px 18px; border-radius: 999px; background: var(--tf-glass, rgba(12, 18, 30, 0.72)); border: 1px solid var(--tf-line, rgba(255, 255, 255, 0.1));
  font-size: 1.15em; font-weight: 800; letter-spacing: 0.04em; white-space: nowrap; text-shadow: 0 1px 4px #000; }
.tut-objective.tut-on { display: flex; overflow: hidden; }
.tut-obj-bar { position: absolute; left: 0; bottom: 0; width: 100%; height: 3px; transform-origin: 0 50%; transform: scaleX(0); background: rgba(255, 255, 255, 0.75); }
.tut-objective.tut-good .tut-obj-bar, .tut-objective.tut-done .tut-obj-bar { background: var(--tut-ok); }
.tut-objective.tut-warn { border-color: var(--tut-accent); color: #ffe2a8; }
.tut-objective.tut-warn .tut-obj-bar { background: var(--tut-accent); }
.tut-obj-text { white-space: pre; font-variant-numeric: tabular-nums; }
.tut-obj-tick { display: none; color: var(--tut-ok); font-size: 1.2em; }
.tut-objective.tut-done { border-color: var(--tut-ok); color: #eafff1; }
.tut-objective.tut-done .tut-obj-tick { display: inline; }
.tut-objective.tut-flash { animation: tut-flash 700ms ease-out; }
@keyframes tut-flash { 0% { transform: translateX(-50%) scale(1.25); box-shadow: 0 0 0 0 rgba(91, 226, 139, 0.8); } 100% { transform: translateX(-50%) scale(1); box-shadow: 0 0 0 18px rgba(91, 226, 139, 0); } }
.tut-hint { position: absolute; left: 50%; top: calc(12vh + var(--tut-safe-t)); transform: translateX(-50%); max-width: min(560px, calc(100vw - 32px)); padding: 8px 18px;
  border-radius: var(--tf-radius-l, 0.6em); background: var(--tf-glass, rgba(12, 18, 30, 0.72)); border-left: 4px solid var(--tut-accent); font-size: 1.1em; text-align: center; opacity: 0; display: none; text-shadow: 0 1px 4px #000; }
.tut-hint.tut-on { display: block; }
.tut-touch .tut-hint { font-size: 1em; }

/* notices */
.tut-notice { position: absolute; left: 50%; top: 40%; transform: translate(-50%, -50%); padding: 10px 28px; border-radius: var(--tf-radius-l, 0.6em); background: var(--tf-glass, rgba(12, 18, 30, 0.72));
  font: 400 1.8em / 1.15 var(--tf-font-display, "Saira Stencil One", "Saira Condensed", system-ui, sans-serif); letter-spacing: 0.03em; text-align: center; opacity: 0; display: none; border-bottom: 3px solid var(--tut-accent2); }
.tut-notice.tut-on { display: block; }
.tut-notice.tut-soft { top: auto; bottom: calc(14vh + var(--tut-safe-b)); font: 800 1.3em / 1.2 var(--tf-font-ui, "Saira Condensed", "Arial Narrow", system-ui, sans-serif); border-bottom-color: var(--tut-accent); }
.tut-fade { position: absolute; inset: 0; background: #000; opacity: 0; }
`;
