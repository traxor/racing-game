// Audio lab section "Music": track picker with render timings, play / stop, intensity slider, final-lap cue and the
// results sting. Import once from audioLab.ts:  import "../music/labMusic";
import { labButton, labEl, labSlider, registerLabSection } from "../lab/labSections";
import { MusicPlayer } from "./MusicPlayer";
import { ALL_TRACKS, STYLES } from "./styles";
import type { TrackId } from "./styles";

registerLabSection("Music", (root, ctx, out) => {
  const music = new MusicPlayer(ctx, out);
  let track: TrackId = "menu";
  const status = labEl("div", { textContent: "pick a track and press Play (the first press renders it)" });
  status.style.cssText = "margin:6px 0;opacity:.75;font:12px monospace;white-space:pre-wrap";
  const picker = labEl("select");
  for (const id of ALL_TRACKS) {
    const s = STYLES[id];
    picker.append(labEl("option", { value: id, textContent: `${id}  (${s.bpm} bpm, ${s.mode})` }));
  }
  picker.addEventListener("change", () => (track = picker.value as TrackId));
  const intensity = labSlider(root, "intensity", 0, 1, 0.5, 0.01, (v) => music.setIntensity(v));

  const play = async (): Promise<void> => {
    const t0 = performance.now();
    status.textContent = `rendering ${track} ...`;
    try {
      await music.prepare(track);
    } catch (e) {
      status.textContent = `render failed: ${String(e)}`;
      return;
    }
    const first = music.renderTimes[track];
    music.play(track, { fadeIn: 0.8, intensity: Number(intensity.el.value) });
    status.textContent = `${track}: playing. wait ${(performance.now() - t0).toFixed(0)} ms${first ? ` (render ${first.toFixed(0)} ms)` : " (cached)"}; cache ${(music.cachedBytes() / 1048576).toFixed(1)} MB`;
  };

  root.prepend(
    picker,
    labButton("Play", () => void play()),
    labButton("Stop (1 s fade)", () => music.stop(1)),
    labButton("Final lap cue", () => music.finalLap()),
    labButton(
      "Results sting",
      () => void music.playSting("results").then(() => (status.textContent = "results sting")),
    ),
    labButton("Intensity 0 / 0.5 / 1", () => {
      const v = Number(intensity.el.value) < 0.25 ? 0.5 : Number(intensity.el.value) < 0.75 ? 1 : 0;
      intensity.set(v);
      music.setIntensity(v);
    }),
  );
  root.append(status);
  root.prepend(labEl("h3", { textContent: "Music (procedural, rendered at load)" }));
});
