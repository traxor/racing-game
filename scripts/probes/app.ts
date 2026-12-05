// Probe: pure app logic (state machine + settings). Run: node scripts/run-ts.mjs scripts/probes/app.ts
import { DEFAULT_SETTINGS } from "../../src/app/AppState";
import type { AppState, RaceSetup } from "../../src/app/AppState";
import { transition } from "../../src/app/appStateMachine";
import { GRAPHICS_PRESETS } from "../../src/app/GraphicsConfig";
import { parseSettings, resolveGraphics } from "../../src/app/Settings";

let fails = 0;
function check(name: string, ok: boolean): void {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
}

export default function (): void {
  const setup: RaceSetup = { mapId: "test-oval", laps: 3, mode: "singlePlayer" };
  let s: AppState = { kind: "boot" };
  s = transition(s, { type: "startRace", setup });
  check("boot -> loading", s.kind === "loading");
  s = transition(s, { type: "raceReady" });
  check("loading -> race", s.kind === "race");
  s = transition(s, { type: "pause" });
  check("race -> paused", s.kind === "paused");
  const same = transition(s, { type: "pause" });
  check("pause while paused is a no-op (same object)", same === s);
  s = transition(s, { type: "resume" });
  check("paused -> race", s.kind === "race");
  s = transition(s, { type: "finish", result: { totalTime: 1, lapTimes: [1], position: 1 } });
  check("race -> results", s.kind === "results");
  s = transition(s, { type: "restart" });
  check("results -> loading (restart)", s.kind === "loading" && s.setup === setup);
  s = transition(s, { type: "loadFailed" });
  check("loadFailed -> menu", s.kind === "menu");
  check("quit from menu is a no-op", transition(s, { type: "quit" }) === s);

  check("empty storage -> defaults", parseSettings(null).graphicsPreset === DEFAULT_SETTINGS.graphicsPreset);
  check("bad json -> defaults", parseSettings("{nope").lastLaps === DEFAULT_SETTINGS.lastLaps);
  check("other version -> defaults", parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, version: 1, graphicsOverrides: { ssao: false } })).graphicsOverrides.ssao === undefined);
  const custom = { ...DEFAULT_SETTINGS, graphicsPreset: "low", graphicsOverrides: { ssao: true, bogus: 1 } };
  const parsed = parseSettings(JSON.stringify(custom));
  check("valid settings round-trip, unknown override keys dropped", parsed.graphicsPreset === "low" && parsed.graphicsOverrides.ssao === true && !("bogus" in parsed.graphicsOverrides));
  check("invalid preset -> defaults", parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, graphicsPreset: "x" })).graphicsPreset === "high");
  check("high preset resolves untouched", JSON.stringify(resolveGraphics(DEFAULT_SETTINGS)) === JSON.stringify(GRAPHICS_PRESETS.high));
  check("off flags apply last", resolveGraphics(DEFAULT_SETTINGS, ["ssao", "shadows"]).shadows === "off" && !resolveGraphics(DEFAULT_SETTINGS, ["ssao"]).ssao);
  if (fails) process.exitCode = 1;
}
