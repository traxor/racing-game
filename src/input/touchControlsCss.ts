// Styles of the touch overlay (injected once by TouchControls; kept as a string so the module stays importable from Node).
// Layout numbers that can be tuned live in TUNING.input.touch and arrive as custom properties on #touch-controls.
export const TOUCH_CONTROLS_CSS = `
#touch-controls {
  position: fixed; inset: 0; z-index: 5; pointer-events: none; touch-action: none;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent;
  font: 800 clamp(13px, 3.3vmin, 20px) / 1.1 var(--tf-font-ui, "Saira Condensed", "Arial Narrow", system-ui, sans-serif);
  color: var(--tf-ink, #eef3fb); letter-spacing: 0.06em; text-transform: uppercase;
  --tc-opacity: 0.8; --tc-scale: 1;
  --tc-safe-l: env(safe-area-inset-left, 0px); --tc-safe-r: env(safe-area-inset-right, 0px);
  --tc-safe-t: env(safe-area-inset-top, 0px); --tc-safe-b: env(safe-area-inset-bottom, 0px);
  --tc-gap: 2vmin;
  --tc-d: calc(var(--tc-drift-vmin) * 1vmin * var(--tc-scale));
  --tc-i: calc(var(--tc-item-vmin) * 1vmin * var(--tc-scale));
  --tc-s: calc(var(--tc-small-vmin) * 1vmin * var(--tc-scale));
}
#touch-controls[hidden] { display: none; }
#touch-controls * { touch-action: none; box-sizing: border-box; }
/* the stick's grab circle (--tc-grab stick radii), centred on the fixed stick spot (placed by translate in JS, mirrored there for .tc-lh) */
.tc-stick-zone { position: absolute; pointer-events: auto; left: 0; top: 0; border-radius: 50%; will-change: transform;
  width: calc(var(--tc-radius) * var(--tc-grab) * 2px); height: calc(var(--tc-radius) * var(--tc-grab) * 2px);
  margin: calc(var(--tc-radius) * var(--tc-grab) * -1px) 0 0 calc(var(--tc-radius) * var(--tc-grab) * -1px); }
.tc-stick { position: absolute; left: 0; top: 0; width: calc(var(--tc-radius) * 2px); height: calc(var(--tc-radius) * 2px); margin: calc(var(--tc-radius) * -1px) 0 0 calc(var(--tc-radius) * -1px);
  border-radius: 50%; border: 2px solid rgba(238, 243, 251, 0.55); background: rgba(16, 24, 38, 0.35); opacity: var(--tc-opacity); will-change: transform; transition: opacity 120ms; }
.tc-stick.tc-idle { opacity: calc(var(--tc-opacity) * 0.45); }
.tc-knob { position: absolute; left: 50%; top: 50%; width: 46%; height: 46%; margin: -23% 0 0 -23%; border-radius: 50%;
  background: rgba(238, 243, 251, 0.55); border: 2px solid rgba(255, 255, 255, 0.8); will-change: transform; }
.tc-stick.tc-reverse .tc-knob { background: rgba(255, 96, 84, 0.6); border-color: rgba(255, 170, 160, 0.9); }
.tc-stick.tc-reverse .tc-knob::after { content: "R"; position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font: 700 16px/1 var(--tf-font-ui, system-ui, sans-serif); color: #fff; }
.tc-btn { position: absolute; pointer-events: auto; display: flex; align-items: center; justify-content: center; flex-direction: column;
  width: var(--tc-size); height: var(--tc-size); border-radius: 50%; right: calc(var(--tc-x) + var(--tc-safe-r)); bottom: calc(var(--tc-y) + var(--tc-safe-b));
  background: rgba(16, 24, 38, 0.55); border: 2px solid rgba(238, 243, 251, 0.5); opacity: var(--tc-opacity);
  backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); transition: background 80ms, border-color 80ms, transform 80ms, opacity 300ms; }
.tc-lh .tc-btn { right: auto; left: calc(var(--tc-x) + var(--tc-safe-l)); }
.tc-btn.tc-on { background: rgba(238, 243, 251, 0.34); border-color: #fff; transform: scale(0.95); opacity: 1; }
.tc-btn.tc-on .tc-icon { filter: brightness(1.5); }
.tc-drift { border: 3px solid #ff9a1f; background: rgba(255, 154, 31, 0.16); }
.tc-drift.tc-on { background: rgba(255, 154, 31, 0.55); border-color: #ffd08a; }
.tc-idle-fade .tc-btn:not(.tc-reset):not(.tc-resetBtn):not(.tc-pause):not(.tc-scoreboard) { opacity: calc(var(--tc-opacity) * 0.5); }
.tc-idle-fade .tc-btn.tc-dim { opacity: calc(var(--tc-opacity) * 0.25); }
.tc-idle-fade .tc-stick { opacity: calc(var(--tc-opacity) * 0.25); }
.tc-btn.tc-dim { opacity: calc(var(--tc-opacity) * 0.5); }
.tc-btn.tc-flash { animation: tc-flash 260ms ease-out; }
@keyframes tc-flash { 0% { transform: scale(1.18); border-color: #fff; } 100% { transform: scale(1); } }
.tc-drift { --tc-size: var(--tc-d); --tc-x: var(--tc-gap); --tc-y: var(--tc-gap); }
.tc-rear { --tc-size: var(--tc-i); --tc-x: calc(var(--tc-gap) * 2.5 + var(--tc-d)); --tc-y: var(--tc-gap); }
/* BRAKE pedal (Pedals scheme): a vertical pill, one DRIFT diameter wide, --tc-pedal-h diameters tall, in the DRIFT corner; --tc-fill is the brake amount */
.tc-pedal { --tc-size: var(--tc-d); --tc-ph: calc(var(--tc-d) * var(--tc-pedal-h)); --tc-x: var(--tc-gap); --tc-y: var(--tc-gap);
  width: var(--tc-d); height: var(--tc-ph); border-radius: calc(var(--tc-d) / 2); overflow: hidden; border: 3px solid #ff6a5e; background: rgba(255, 96, 84, 0.12); }
.tc-pedal-fill { position: absolute; left: 0; right: 0; bottom: 0; height: calc(var(--tc-fill, 0) * 100%); background: rgba(255, 96, 84, 0.55); pointer-events: none; }
.tc-pedal .tc-label { position: relative; font-size: 1.15em; }
.tc-pedal.tc-on { background: rgba(255, 96, 84, 0.2); border-color: #ffb0a8; }
.tc-pedal.tc-pedal-drift { border-color: #ff9a1f; background: rgba(255, 154, 31, 0.16); }
.tc-pedal.tc-pedal-drift .tc-pedal-fill { background: rgba(255, 154, 31, 0.55); }
.tc-roof { --tc-size: var(--tc-i); --tc-x: calc(var(--tc-gap) + var(--tc-d) * 0.2); --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d)); }
/* FRONT (v23): above REAR; BACK moves to the left of REAR on the bottom row (Joystick and Pedals) */
.tc-front { --tc-size: var(--tc-i); --tc-x: calc(var(--tc-gap) * 2.5 + var(--tc-d)); --tc-y: calc(var(--tc-gap) * 2 + var(--tc-i)); }
.tc-lookBack { --tc-size: var(--tc-s); --tc-x: calc(var(--tc-gap) * 3 + var(--tc-d) + var(--tc-i)); --tc-y: var(--tc-gap); }
/* Pedals, Brake + steer: no DRIFT button; ROOF sits above the taller pedal, REAR stays beside it */
.tc-pedals .tc-roof { --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d) * var(--tc-pedal-h)); }
/* Pedals, Separate button: DRIFT left of the pedal, REAR above DRIFT, ROOF above the pedal, BACK to the left of REAR.
   Width 3 gaps + 1.5 d + 0.5 i + s = ~64 vmin at size M (~76 at L): fits 667 x 375 beside the stick without shrinking DRIFT. */
.tc-pd-button .tc-drift { --tc-x: calc(var(--tc-gap) * 2 + var(--tc-d)); --tc-y: var(--tc-gap); }
.tc-pd-button .tc-rear { --tc-x: calc(var(--tc-gap) * 2 + var(--tc-d) * 1.5 - var(--tc-i) * 0.5); --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d)); }
.tc-pd-button .tc-roof { --tc-x: calc(var(--tc-gap) + (var(--tc-d) - var(--tc-i)) / 2); --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d) * var(--tc-pedal-h)); }
/* FRONT: bottom row, left of DRIFT (width 3 gaps + 2 d + i = ~74 vmin at size M) */
.tc-pd-button .tc-front { --tc-x: calc(var(--tc-gap) * 3 + var(--tc-d) * 2); --tc-y: var(--tc-gap); }
.tc-pd-button .tc-lookBack { --tc-x: calc(var(--tc-gap) * 3 + var(--tc-d) * 1.5 + var(--tc-i) * 0.5); --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d)); }
.tc-reset { --tc-size: var(--tc-s); right: auto; left: 50%; bottom: auto; top: 42%; width: auto; min-width: calc(var(--tc-s) * 2.4); height: calc(var(--tc-s) * 0.95);
  padding: 0 1.6em; border-radius: 999px; border: 3px solid #ff5a2b; background: rgba(120, 24, 8, 0.78); opacity: 1; transform: translateX(-50%);
  animation: tc-reset-pulse 900ms ease-in-out infinite; }
.tc-reset .tc-label { font-size: 1.25em; letter-spacing: 0.12em; }
.tc-reset.tc-on { transform: translateX(-50%) scale(0.95); background: rgba(255, 90, 43, 0.75); }
@keyframes tc-reset-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(255, 90, 43, 0.55); } 50% { box-shadow: 0 0 0 10px rgba(255, 90, 43, 0); } }
.tc-lh .tc-reset { left: 50%; right: auto; }
.tc-pause { --tc-size: var(--tc-s); right: auto; left: calc(var(--tc-gap) + var(--tc-safe-l)); bottom: auto; top: calc(var(--tc-gap) + var(--tc-safe-t)); }
/* third in the left column (pause, reset, list): beside the pause button it would sit on the radar */
.tc-scoreboard { --tc-size: var(--tc-s); right: auto; left: calc(var(--tc-gap) + var(--tc-safe-l)); bottom: auto; top: calc(var(--tc-gap) * 2.4 + var(--tc-safe-t) + var(--tc-s) * 2); }
.tc-lh .tc-scoreboard { left: calc(var(--tc-gap) + var(--tc-safe-l)); }
.tc-scoreboard::before { content: ""; width: 40%; height: 34%; background: repeating-linear-gradient(#eef3fb 0 18%, transparent 18% 41%); border-radius: 1px; }
.tc-scoreboard.tc-active { background: rgba(238, 243, 251, 0.34); border-color: #fff; }
.tc-lh .tc-pause { left: calc(var(--tc-gap) + var(--tc-safe-l)); }
.tc-btn[hidden], .tc-stick[hidden], .tc-stick-zone[hidden] { display: none; }
/* spectator mode (TouchControls.setSpectating): NEXT takes the ROOF spot, PREV the REAR spot, in every scheme */
.tc-specNext, .tc-specPrev { --tc-size: var(--tc-i); border-color: #8fd3ff; }
.tc-specNext { --tc-x: calc(var(--tc-gap) + var(--tc-d) * 0.2); --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d)); }
.tc-specPrev { --tc-x: calc(var(--tc-gap) * 2.5 + var(--tc-d)); --tc-y: var(--tc-gap); }
.tc-pedals .tc-specNext { --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d) * var(--tc-pedal-h)); }
.tc-pd-button .tc-specPrev { --tc-x: calc(var(--tc-gap) * 2 + var(--tc-d) * 1.5 - var(--tc-i) * 0.5); --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d)); }
.tc-pd-button .tc-specNext { --tc-x: calc(var(--tc-gap) + (var(--tc-d) - var(--tc-i)) / 2); --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d) * var(--tc-pedal-h)); }
/* END RACE (v0.48): a pill at the top centre while only bots are left racing, under the race timer (11vh: the timer's height) */
.tc-endRace { --tc-size: var(--tc-s); right: auto; left: 50%; bottom: auto; top: calc(var(--tc-gap) + var(--tc-safe-t) + 11vh); width: auto; min-width: calc(var(--tc-s) * 2.4);
  height: calc(var(--tc-s) * 0.95); padding: 0 1.6em; border-radius: 999px; border: 3px solid #8fd3ff; background: rgba(10, 40, 70, 0.78); opacity: 1; transform: translateX(-50%); }
.tc-endRace .tc-icon { display: none; }
.tc-endRace .tc-label { font-size: 1.1em; letter-spacing: 0.12em; white-space: nowrap; text-transform: uppercase; }
.tc-specNext .tc-icon, .tc-specPrev .tc-icon { display: none; }
.tc-specNext::before { content: "\\25B6"; font-size: calc(var(--tc-i) * 0.36); line-height: 1; }
.tc-specPrev::before { content: "\\25C0"; font-size: calc(var(--tc-i) * 0.36); line-height: 1; }
.tc-specNext .tc-label, .tc-specPrev .tc-label { font-size: 0.75em; }
.tc-icon { width: 52%; height: 52%; background-size: contain; background-repeat: no-repeat; background-position: center; pointer-events: none; }
.tc-roof .tc-icon, .tc-rear .tc-icon, .tc-front .tc-icon { width: 78%; height: 78%; }
.tc-drift .tc-icon, .tc-lookBack .tc-icon, .tc-reset .tc-icon, .tc-resetBtn .tc-icon, .tc-pause .tc-icon, .tc-scoreboard .tc-icon { display: none; }
.tc-label { pointer-events: none; font-size: 1.1em; text-align: center; }
.tc-roof .tc-label, .tc-rear .tc-label, .tc-front .tc-label { font-size: 0.7em; max-width: 92%; white-space: nowrap; overflow: hidden; }
/* an item icon fills the button; the name is only shown as a pill for warnings (OVERHEAT) */
.tc-has-icon .tc-label { display: none; }
.tc-has-icon.tc-warn .tc-label { display: block; position: absolute; left: 50%; bottom: 6%; transform: translateX(-50%); padding: 0.1em 0.6em; border-radius: 1em; background: rgba(160, 24, 12, 0.95); border: 1px solid #fff; font-size: 0.75em; }
.tc-chip { position: absolute; left: -6%; bottom: -4%; max-width: 90%; padding: 0.1em 0.55em; border-radius: 1em; background: rgba(16, 24, 38, 0.92);
  border: 1px solid rgba(238, 243, 251, 0.6); font-size: 0.85em; pointer-events: none; white-space: nowrap; }
.tc-chip:empty { display: none; }
.tc-drift .tc-label { font-size: 1.35em; }
.tc-badge { position: absolute; right: -8%; top: -8%; min-width: 1.9em; padding: 0.05em 0.35em; border-radius: 1em; font-size: 1.2em; background: var(--tf-accent-2, #ffb224); border: 2px solid var(--tf-bg0, #070b12); color: var(--tf-bg0, #070b12); text-align: center; pointer-events: none; }
.tc-badge:empty { display: none; }
.tc-ring { position: absolute; inset: -4px; border-radius: 50%; pointer-events: none; display: none;
  background: conic-gradient(var(--tc-ring-color, #ffb224) calc(var(--tc-ring, 0) * 360deg), rgba(255,255,255,0.12) 0);
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3px)); mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3px)); }
.tc-ring.tc-ring-on { display: block; }
.tc-pause .tc-label, .tc-resetBtn .tc-label, .tc-scoreboard .tc-label { display: none; }
/* the small always-on RESET button, directly under PAUSE */
.tc-resetBtn { --tc-size: var(--tc-s); right: auto; left: calc(var(--tc-gap) + var(--tc-safe-l)); bottom: auto; top: calc(var(--tc-gap) * 1.7 + var(--tc-safe-t) + var(--tc-s)); }
.tc-resetBtn::before { content: "\\21BA"; font-size: calc(var(--tc-s) * 0.62); line-height: 1; font-weight: 700; margin-top: -4%; }
/* armed (input/resetConfirm.ts): the small RESET reads CONFIRM and pulses while its ring drains */
.tc-resetBtn.tc-armed::before { content: ""; }
.tc-resetBtn.tc-armed::after { content: "CONFIRM"; position: absolute; font-size: calc(var(--tc-s) * 0.19); font-weight: 800; letter-spacing: 0.02em; color: var(--tf-accent-2, #ffb224); }
.tc-resetBtn.tc-armed { animation: tc-spot-pulse 700ms ease-in-out infinite; border-color: #ffb224 !important; }
.tc-pause::before { content: ""; width: 34%; height: 40%; background: linear-gradient(90deg, #eef3fb 0 34%, transparent 34% 66%, #eef3fb 66%); border-radius: 1px; }
/* tutorial spotlight (TouchControls.spotlightAll): a pulse ring on the spotlit controls; the stick shows the coach's thumb */
.tc-spot { z-index: 2; border-color: #fff !important; animation: tc-spot-pulse 1000ms ease-in-out infinite; }
@keyframes tc-spot-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(255, 255, 255, 0.75); } 50% { box-shadow: 0 0 0 12px rgba(255, 255, 255, 0); } }
.tc-spot-stick .tc-coach { display: block; }
.tc-spot-stick .tc-coach-legend, .tc-spot-stick .tc-coach-steer > div:last-child { display: none; }
.tc-spot-stick .tc-coach-steer { top: var(--tc-oy, 68%); transform: translate(-50%, -50%); width: auto; }
.tc-coach { position: absolute; inset: 0; pointer-events: none; display: none; }
.tc-coaching .tc-coach { display: block; }
.tc-coaching .tc-btn:not(.tc-pause):not(.tc-scoreboard):not(.tc-reset):not(.tc-resetBtn) { animation: tc-coach-pulse 1100ms ease-in-out infinite; border-color: #fff; }
@keyframes tc-coach-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(255, 255, 255, 0.55); } 50% { box-shadow: 0 0 0 8px rgba(255, 255, 255, 0); } }
/* above the fixed stick (--tc-ox / --tc-oy: its centre in px, set by JS, mirrored for left-handed) */
.tc-coach-steer { position: absolute; left: var(--tc-ox, 16%); top: calc(var(--tc-oy, 68%) - var(--tc-radius) * 1px - 2vmin); transform: translate(-50%, -100%); width: 44vmin;
  display: flex; flex-direction: column; align-items: center; gap: 0.8vmin; text-align: center;
  font-size: 1.3em; text-shadow: 0 1px 4px #000; opacity: 0.9; }
.tc-coach-arrow { width: 9vmin; height: 9vmin; border-radius: 50%; background: rgba(238, 243, 251, 0.5); border: 2px solid #fff; animation: tc-thumb 1400ms ease-in-out infinite; }
@keyframes tc-thumb { 0%, 100% { transform: translateX(-6vmin); } 50% { transform: translateX(6vmin); } }
.tc-coach-legend { position: absolute; right: calc(var(--tc-gap) * 2 + var(--tc-safe-r)); top: 14%; padding: 1.2vmin 1.8vmin; border-radius: 1.4vmin; background: var(--tf-glass, rgba(12, 18, 30, 0.72)); border: 1px solid var(--tf-line, rgba(255, 255, 255, 0.1)); line-height: 1.7; font-size: 0.95em; }
.tc-coach-legend b { color: #ffb224; margin-right: 0.4em; }
.tc-lh .tc-coach-legend { right: auto; left: calc(var(--tc-gap) * 2 + var(--tc-safe-l)); }
`;
