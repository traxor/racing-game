// Probe: pure menu logic (formatting, track length, overrides, focus navigation, pad repeat).
// Run: node scripts/run-ts.mjs scripts/probes/menu-logic.ts
import { MAPS } from "../../src/maps";
import { GRAPHICS_PRESETS } from "../../src/app/GraphicsConfig";
import { PadNav, bestLapIndex, effectiveGraphics, formatLength, formatTime, isCustom, moveFocus, ordinal, trackLength, withOverride } from "../../src/ui/menu/menuLogic";
import type { Box } from "../../src/ui/menu/menuLogic";

let fails = 0;
function check(name: string, ok: boolean): void {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
}

export default function (): void {
  check("formatTime 83.4567", formatTime(83.4567) === "1:23.457");
  check("formatTime 0", formatTime(0) === "0:00.000");
  check("formatTime 59.9996 rolls over", formatTime(59.9996) === "1:00.000");
  check("formatTime 600.5", formatTime(600.5) === "10:00.500");
  check("formatTime invalid", formatTime(NaN) === "-:--.---" && formatTime(-1) === "-:--.---");
  check("ordinals", [1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal).join() === "1st,2nd,3rd,4th,11th,12th,13th,21st,22nd");
  check("bestLapIndex", bestLapIndex([30, 28.5, 29, 28.5]) === 1 && bestLapIndex([]) === -1);
  check("formatLength", formatLength(2437) === "2.4 km" && formatLength(640) === "640 m");

  for (const m of MAPS) {
    const len = trackLength(m.controlPoints);
    check(`track length of ${m.id} is plausible (${Math.round(len)} m)`, len > 300 && len < 20000);
  }
  const square = [0, 1, 2, 3].map((i) => ({ x: [0, 100, 100, 0][i]!, y: 0, z: [0, 0, 100, 100][i]! }));
  const sq = trackLength(square);
  check("square 100m loop smoothed is between 300 and 450 m", sq > 300 && sq < 450);

  const hp = GRAPHICS_PRESETS.high;
  check("overrides equal to preset are dropped", Object.keys(withOverride("high", { ssao: false }, "ssao", hp.ssao)).length === 0);
  const o = withOverride("high", {}, "bloom", false);
  check("override set", o.bloom === false && isCustom({ graphicsPreset: "high", graphicsOverrides: o }));
  check("stale override equal to preset is not custom", !isCustom({ graphicsPreset: "high", graphicsOverrides: { bloom: true } }));
  check("effectiveGraphics merges", !effectiveGraphics({ graphicsPreset: "high", graphicsOverrides: o }).bloom);

  const boxes: Box[] = [
    { left: 0, top: 0, width: 100, height: 40 },
    { left: 0, top: 60, width: 100, height: 40 },
    { left: 120, top: 0, width: 100, height: 40 },
    { left: 120, top: 60, width: 100, height: 40 },
  ];
  check("focus down", moveFocus(boxes, 0, "down") === 1);
  check("focus right", moveFocus(boxes, 1, "right") === 3);
  check("focus up from top is none", moveFocus(boxes, 0, "up") === -1);
  check("focus left", moveFocus(boxes, 3, "left") === 1);
  check("no current -> top-left", moveFocus(boxes, -1, "down") === 0);
  check("empty list", moveFocus([], 0, "down") === -1);

  const nav = new PadNav(400, 100);
  const idle = { buttons: [] as boolean[], axes: [0, 0] };
  const dpadDown = { buttons: Object.assign([] as boolean[], { 13: true }), axes: [0, 0] };
  check("pad: edge fires once", nav.update(dpadDown, 0).join() === "down" && nav.update(dpadDown, 100).length === 0);
  check("pad: repeats after delay", nav.update(dpadDown, 400).join() === "down" && nav.update(dpadDown, 450).length === 0 && nav.update(dpadDown, 500).join() === "down");
  nav.update(idle, 600);
  const stick = { buttons: [] as boolean[], axes: [0.9, 0] };
  check("pad: stick right", nav.update(stick, 700).join() === "right");
  const a = { buttons: Object.assign([] as boolean[], { 0: true }), axes: [0, 0] };
  nav.update(idle, 800);
  check("pad: A confirms once, never repeats", nav.update(a, 900).join() === "confirm" && nav.update(a, 5000).length === 0);
  nav.update(idle, 5100);
  nav.blockUntilRelease();
  check("pad: blocked while held, free after release", nav.update(a, 5200).length === 0 && nav.update(idle, 5300).length === 0 && nav.update(a, 5400).join() === "confirm");
  if (fails) process.exitCode = 1;
}
