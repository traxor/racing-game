// Audio lab section "Effects": a button per cue, positional playback controls, a driving simulation for the loops
// (speed / slip sliders) and the ambience picker. Registered through labSections; import this file once from audioLab.ts:
//   import "../sfx/labSfx";
import { AudioSystem } from "../AudioSystem";
import { updateListener } from "../Listener";
import { AmbiencePlayer } from "../ambience/AmbiencePlayer";
import type { AmbienceTheme, EmitterKind } from "../ambience/themes";
import { registerLabSection, labButton, labEl, labSlider } from "../lab/labSections";
import { tunnelMix } from "../mixLogic";
import { CUES, SFX_CUE_IDS } from "./cues";
import type { SfxCueId } from "./cues";
import { SfxPlayer } from "./SfxPlayer";
import type { LoopHandle } from "./SfxPlayer";

const GROUPS: [string, SfxCueId[]][] = [
  [
    "Car and world",
    [
      "suspensionThump",
      "landingLight",
      "landingHeavy",
      "impactSmall",
      "impactMedium",
      "impactHeavy",
      "windowCrack",
      "glassShatter",
      "waterSplash",
      "boostStart",
      "boostPad",
      "respawn",
      "respawnShield",
      "puncturePop",
      "repairKit",
    ],
  ],
  [
    "Snow and ice",
    [
      "iceCrack",
      "iceOpen",
      "iceSplash",
      "iceBubbles",
      "iceRefreeze",
      "rimBoom",
      "sunk",
      "iceCreak",
      "iceBoom",
      "ravenCall",
      "snowSlide",
    ],
  ],
  [
    "Explosions",
    ["explosionSmall", "explosionMedium", "explosionBig", "explosionSmallFar", "explosionMediumFar", "explosionBigFar"],
  ],
  [
    "Weapons",
    [
      "boxBreak",
      "rollTick",
      "revealOffensive",
      "revealDefensive",
      "missileLaunch",
      "dartLaunch",
      "hornetLaunch",
      "skyhammerLaunch",
      "skyhammerWhistle",
      "skyhammerRefuse",
      "lockBeep",
      "lockAcquired",
      "gatlingSpinUp",
      "gatlingSpinDown",
      "gatlingOverheat",
      "gatlingCooled",
      "bulletHitCar",
      "bulletHitDirt",
      "bulletHitConcrete",
      "ramHit",
      "shieldHit",
      "shieldBreak",
      "flareLaunch",
      "oilSplat",
      "spikesDrop",
      "barrierDrop",
      "mineArm",
      "grappleFire",
      "chainLaunch",
      "chainClank",
      "tetherHook",
      "tetherSnap",
      "mineChirp",
    ],
  ],
  [
    "Race flow",
    [
      "countdownBeep",
      "countdownGo",
      "lapComplete",
      "bestLap",
      "finalLap",
      "raceFinish",
      "placeGained",
      "placeLost",
      "wrongWay",
      "missedGate",
      "zoneWarn",
      "zoneClose",
      "zoneAlarm",
      "stuckPing",
      "resetArm",
      "shieldEnd",
    ],
  ],
  [
    "Menu",
    ["uiHover", "uiSelect", "uiBack", "uiTick", "garageClass", "garagePaint", "startRace", "lobbyJoin", "lobbyReady"],
  ],
];
const LOOPS: SfxCueId[] = SFX_CUE_IDS.filter(
  (id) => (CUES[id].loop && CUES[id].bus === "sfx") || id === "missileWarning",
);

registerLabSection("Effects", (root, ctx, out) => {
  const system = new AudioSystem({ context: ctx, destination: out });
  const sfx = new SfxPlayer(system);
  updateListener(ctx, { x: 0, y: 1.2, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 1, z: 0 });
  const state = { azimuth: 0, distance: 0, rate: 1 };
  const status = labEl("div", { textContent: "" });
  status.style.cssText = "margin:6px 0;opacity:.7;font:12px monospace";
  const pos = (): { x: number; y: number; z: number } | undefined =>
    state.distance > 0
      ? { x: Math.sin(state.azimuth) * state.distance, y: 1, z: Math.cos(state.azimuth) * state.distance }
      : undefined;

  root.append(labEl("h3", { textContent: "One-shots" }));
  labSlider(root, "azimuth", -180, 180, 0, 5, (v) => (state.azimuth = (v * Math.PI) / 180));
  labSlider(root, "distance m", 0, 400, 0, 5, (v) => (state.distance = v));
  const note = labEl("div", {
    textContent: "distance 0 = flat (own car / UI); above 0 = positional with distance lowpass",
  });
  note.style.cssText = "opacity:.6;font-size:12px;margin-bottom:4px";
  root.append(note);
  for (const [name, ids] of GROUPS) {
    const row = labEl("div");
    row.append(labEl("strong", { textContent: name + ": " }));
    for (const id of ids) row.append(labButton(id, () => sfx.play(id, { position: pos() })));
    root.append(row);
  }
  const seq = labEl("div");
  seq.append(
    labEl("strong", { textContent: "Sequences: " }),
    labButton("countdown 3-2-1-GO", () => {
      for (let i = 0; i < 3; i++) sfx.play("countdownBeep", { delay: i, pitch: 1 });
      sfx.play("countdownGo", { delay: 3 });
    }),
    labButton("darts x3", () => [0, 0.09, 0.18].forEach((d) => sfx.play("dartLaunch", { position: pos(), delay: d }))),
    labButton("gatling burst", () => {
      sfx.play("gatlingSpinUp", { position: pos() });
      const h = sfx.loop("gatlingFire", { position: pos(), gain: 0 });
      setTimeout(() => h.setGain(1, 0.03), 300);
      setTimeout(() => {
        h.stop(0.05);
        sfx.play("gatlingSpinDown", { position: pos() });
      }, 2300);
    }),
    labButton("item roll", () => {
      for (let i = 0; i < 10; i++) sfx.play("rollTick", { delay: i * 0.09 + i * i * 0.006, pitch: 1 + i * 0.03 });
      sfx.play(Math.random() < 0.5 ? "revealOffensive" : "revealDefensive", { delay: 1.3 });
    }),
  );
  root.append(seq);

  root.append(labEl("h3", { textContent: "Loops" }));
  const running = new Map<SfxCueId, LoopHandle>();
  const loopRow = labEl("div");
  for (const id of LOOPS) {
    const b = labButton(id, () => {
      const h = running.get(id);
      if (h) {
        h.stop(0.2);
        running.delete(id);
        b.style.outline = "";
        return;
      }
      running.set(id, sfx.loop(id, { position: pos() }));
      running.get(id)!.setRate(state.rate);
      b.style.outline = "2px solid #4af";
    });
    loopRow.append(b);
  }
  root.append(loopRow);
  labSlider(root, "loop rate", 0.5, 2, 1, 0.01, (v) => {
    state.rate = v;
    running.forEach((h) => h.setRate(v));
  });
  labSlider(root, "loop gain", 0, 1.2, 1, 0.01, (v) => running.forEach((h) => h.setGain(v)));
  labSlider(root, "muffle Hz", 300, 20000, 20000, 100, (v) => running.forEach((h) => h.setFilter(v)));

  root.append(labEl("h3", { textContent: "Tunnel reverb" }));
  const tunnelNote = labEl("div", {
    textContent:
      "0 = open air, 1 = deep inside a tunnel: reverb send on the engine and sfx buses, ambience and music duck (start a loop or press a cue to hear it)",
  });
  tunnelNote.style.cssText = "opacity:.6;font-size:12px;margin-bottom:4px";
  root.append(tunnelNote);
  labSlider(root, "tunnel depth", 0, 1, 0, 0.01, (v) => {
    const m = tunnelMix(v);
    system.setTunnelMix({ wet: m.wet, ambience: m.ambience, music: m.music });
    running.get("wind")?.setGain(m.wind);
  });

  root.append(labEl("h3", { textContent: "Driving simulation" }));
  let drive: { wind: LoopHandle; roll: LoopHandle; squeal: LoopHandle } | null = null;
  let speed = 0;
  let slip = 0;
  const apply = (): void => {
    if (!drive) return;
    const k = speed / 80;
    drive.wind.setGain(k * k * 1.2);
    drive.wind.setRate(0.8 + k * 0.5);
    drive.roll.setGain(Math.min(1, k * 1.4));
    drive.roll.setRate(0.5 + k * 1.1);
    drive.squeal.setGain(slip * slip);
    drive.squeal.setRate(0.95 + slip * 0.08);
  };
  root.append(
    labButton("start / stop driving loops", () => {
      if (drive) {
        drive.wind.stop();
        drive.roll.stop();
        drive.squeal.stop();
        drive = null;
        return;
      }
      drive = {
        wind: sfx.loop("wind", { gain: 0 }),
        roll: sfx.loop("rollAsphalt", { gain: 0 }),
        squeal: sfx.loop("tyreSqueal", { gain: 0 }),
      };
      apply();
    }),
  );
  labSlider(root, "speed m/s", 0, 90, 0, 1, (v) => {
    speed = v;
    apply();
  });
  labSlider(root, "slip", 0, 1, 0, 0.01, (v) => {
    slip = v;
    apply();
  });

  root.append(labEl("h3", { textContent: "Ambience" }));
  let amb: AmbiencePlayer | null = null;
  let ticker: ReturnType<typeof setInterval> | null = null;
  const themes: AmbienceTheme[] = ["forest", "canyon", "cityDay", "cityNight", "alpine", "test"];
  const sel = labEl("select");
  for (const t of themes) sel.append(labEl("option", { value: t, textContent: t }));
  const stop = (): void => {
    amb?.dispose();
    amb = null;
    if (ticker) clearInterval(ticker);
    ticker = null;
  };
  root.append(
    sel,
    labButton("start ambience", () => {
      stop();
      amb = new AmbiencePlayer(system, sel.value as AmbienceTheme);
      status.textContent = "rendering bed...";
      void amb.start().then(() => (status.textContent = `ambience ${sel.value} playing`));
      ticker = setInterval(() => amb?.update({ x: 0, y: 1, z: 0 }, 0.5), 500);
    }),
    labButton("stop ambience", stop),
  );
  const kinds: EmitterKind[] = ["fountain", "canal", "lake", "ice", "neon"];
  for (const k of kinds)
    root.append(
      labButton(`+ ${k} emitter (${k === "neon" ? "20" : "40"} m)`, () =>
        amb?.addEmitter(k, {
          x: Math.sin(state.azimuth) * (k === "neon" ? 20 : 40),
          y: 1,
          z: Math.cos(state.azimuth) * (k === "neon" ? 20 : 40),
        }),
      ),
    );
  root.append(status);
  root.append(
    labButton("preload all (timed)", () => {
      const t0 = performance.now();
      void sfx
        .preload()
        .then(
          () =>
            (status.textContent = `rendered ${sfx.stats().buffers} buffers in ${(performance.now() - t0).toFixed(0)} ms`),
        );
    }),
  );
});
