// Replica-mode check: an authoritative headless session feeds snapshots to a headless replica session.
//   node scripts/replica-probe.mjs        (exit code 0 = pass)
import { spawnSync } from "node:child_process";
const r = spawnSync(
  process.execPath,
  ["scripts/run-ts.mjs", "scripts/probes/replica-probe.ts", ...process.argv.slice(2)],
  { stdio: "inherit" },
);
process.exit(r.status ?? 1);
