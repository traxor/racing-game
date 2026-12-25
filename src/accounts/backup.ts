/// <reference types="node" />
// Copies of the accounts database (docs/ACCOUNTS.md "Backups"): SQLite's own backup, because a copied live file can be torn.
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";

const KEEP = 14;
const NIGHTLY = /^accounts-\d{4}-\d{2}-\d{2}\.db$/;
/** Copies made before an update: gone after as many days, so a deleted account leaves these too. */
const BEFORE_UPDATE = /^before-update-.*\.db$/;
const CHECK_MS = 30 * 60_000;

/** Writes `<dir>/<name>.db`, checked before it gets its name. Replaces one with the same name. */
export async function backupDatabase(db: DatabaseSync, dir: string, name: string): Promise<string> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${name}.db`);
  const part = `${file}.part`;
  rmSync(part, { force: true });
  await backup(db, part);
  chmodSync(part, 0o600);
  const copy = new DatabaseSync(part);
  try {
    copy.exec("PRAGMA journal_mode = DELETE"); // one file, no -wal beside it
    const verdict = copy.prepare("PRAGMA integrity_check").get()?.integrity_check;
    if (verdict !== "ok") throw new Error(`the backup is damaged: ${String(verdict)}`);
  } finally {
    copy.close();
  }
  renameSync(part, file);
  return file;
}

/** One copy per UTC day, the newest 14 kept. Does nothing when today's exists. */
export async function nightlyBackup(db: DatabaseSync, dir: string, now = new Date()): Promise<void> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `accounts-${now.toISOString().slice(0, 10)}`;
  for (const f of readdirSync(dir))
    if (BEFORE_UPDATE.test(f) && now.getTime() - statSync(join(dir, f)).mtimeMs > KEEP * 86_400_000)
      rmSync(join(dir, f));
  if (readdirSync(dir).includes(`${name}.db`)) return;
  await backupDatabase(db, dir, name);
  const old = readdirSync(dir)
    .filter((f) => NIGHTLY.test(f))
    .sort()
    .slice(0, -KEEP);
  for (const f of old) rmSync(join(dir, f));
}

/** Checks now and every half hour whether today's copy is there. Returns a stop that waits for a running copy. */
export function startNightlyBackups(db: DatabaseSync, dir: string): () => Promise<void> {
  let running = Promise.resolve();
  const run = (): void => {
    running = running
      .then(() => nightlyBackup(db, dir))
      .catch((e: unknown) => console.error("[accounts] backup failed", e));
  };
  run();
  const timer = setInterval(run, CHECK_MS);
  return () => {
    clearInterval(timer);
    return running;
  };
}
