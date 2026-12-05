// The saved scenario files (scenarios/offline/*.json, scenarios/online/*.json), bundled by Vite: the headless
// runners (through ssrLoadModule) and the browser sandbox both read them from here. In dev, saving a file from the
// sandbox updates this list through HMR. Owned by the lead.
import { validateScenario } from "./scenario";
import type { ScenarioDef } from "./scenario";

const files = import.meta.glob<unknown>("/scenarios/{offline,online}/*.json", { eager: true, import: "default" });

export interface LibraryEntry {
  /** File path relative to the project root, e.g. "scenarios/online/respawn-replicated.json". */
  file: string;
  /** The validated scenario, or null if the file is invalid (see error). */
  def: ScenarioDef | null;
  error?: string;
}

/** Every saved scenario, sorted by path. Invalid files are listed with their error, not thrown. */
export function scenarioLibrary(): LibraryEntry[] {
  return Object.keys(files)
    .sort()
    .map((path) => {
      const file = path.replace(/^\//, "");
      try {
        return { file, def: validateScenario(files[path]) };
      } catch (e) {
        return { file, def: null, error: e instanceof Error ? e.message : String(e) };
      }
    });
}

/** The saved scenario with this name, or undefined. */
export function findScenario(name: string): ScenarioDef | undefined {
  return scenarioLibrary().find((e) => e.def?.name === name)?.def ?? undefined;
}
