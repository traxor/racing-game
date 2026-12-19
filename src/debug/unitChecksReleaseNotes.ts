// unit: release notes (ui/menu/releaseNotes.ts): one entry per day in order, the shape, and an update in every PR (the version).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RELEASE_NOTES, compareVersions, formatNoteDate } from "../ui/menu/releaseNotes";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const SEMVER = /^\d+\.\d+\.\d+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function releaseNoteChecks(r: UnitRecorder): void {
  r.ok("release notes: not empty", RELEASE_NOTES.length > 0);
  r.ok(
    "release notes: versions are semver",
    RELEASE_NOTES.every((n) => SEMVER.test(n.version)),
  );
  r.ok(
    "release notes: dates are YYYY-MM-DD",
    RELEASE_NOTES.every((n) => DAY.test(n.date)),
  );
  const order = RELEASE_NOTES.slice(1).every((n, i) => compareVersions(RELEASE_NOTES[i]!.version, n.version) > 0);
  r.ok("release notes: the versions go down with the days", order);
  const dates = RELEASE_NOTES.slice(1).every((n, i) => RELEASE_NOTES[i]!.date > n.date);
  r.ok("release notes: one entry per day, newest first", dates);
  const empty = RELEASE_NOTES.filter(
    (n) => (n.gameplay?.length ?? 0) + (n.other?.length ?? 0) + (n.fixes?.length ?? 0) === 0,
  ).map((n) => n.date);
  r.ok(`release notes: every day has a line (${empty.join(", ") || "ok"})`, empty.length === 0);
  const lines = RELEASE_NOTES.flatMap((n) => [...(n.gameplay ?? []), ...(n.other ?? []), ...(n.fixes ?? [])]);
  r.ok(
    "release notes: no blank lines",
    lines.every((l) => l.trim().length > 0),
  );

  // every PR updates the notes: the newest entry names the version being built (CLAUDE.md, Working rules)
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { version: string };
  const newest = RELEASE_NOTES[0]!.version;
  r.ok(
    `release notes: the newest entry's version (${newest}) is package.json's (${pkg.version}): every PR updates the release notes`,
    newest === pkg.version,
  );

  r.ok("release notes: compareVersions orders by number", compareVersions("0.10.0", "0.9.9") > 0);
  r.ok("release notes: compareVersions equal", compareVersions("1.2.3", "1.2.3") === 0);
  r.eq("release notes: date format", formatNoteDate("2026-12-19"), "19 Dec 2026");
  r.eq("release notes: a bad date is shown as it is", formatNoteDate("soon"), "soon");
}

export function releaseNoteSuites(): UnitSuite[] {
  return [{ name: "unit: release notes", run: releaseNoteChecks }];
}
