/// <reference types="node" />
// Starts the accounts service: settings, database, sign-in, HTTP. Shared by the dev script and the bundle.
import type { AddressInfo } from "node:net";
import { trustedHeaderFromEnv } from "../server/clientAddress";
import { createAuth } from "./auth";
import { backupDatabase, startNightlyBackups } from "./backup";
import { parseAccountsConfig } from "./config";
import { SCHEMA_VERSION, migrateGameTables, openDatabase, schemaVersion } from "./db";
import { createAccountsServer } from "./httpServer";

export interface AccountsService {
  port: number;
  close(): Promise<void>;
}

export async function startAccounts(env: Record<string, string | undefined>): Promise<AccountsService> {
  const config = parseAccountsConfig(env);
  const authDb = openDatabase(config.dbPath);
  const db = openDatabase(config.dbPath, { wait: false });
  // a version-named copy: a restart in the middle replaces it with the same thing, and it never pushes a nightly one out
  const from = schemaVersion(db);
  const copyFirst = async (): Promise<void> => {
    if (config.backupDir && from > 0) await backupDatabase(db, config.backupDir, `before-update-from-${from}`);
  };
  if (from < SCHEMA_VERSION) await copyFirst();
  const auth = await createAuth(config, authDb, trustedHeaderFromEnv(env), copyFirst);
  migrateGameTables(db); // after the library's: ours refer to its user table
  const server = createAccountsServer({
    db,
    auth,
    playOrigin: config.playOrigin,
    providers: Object.keys(config.providers),
  });
  const stopBackups = config.backupDir ? startNightlyBackups(db, config.backupDir) : null;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, resolve);
  });
  const port = (server.address() as AddressInfo).port;
  console.log(
    `accounts service on ${config.host}:${port}, for ${config.playOrigin}, sign-in: ${Object.keys(config.providers).join(", ")}`,
  );
  return {
    port,
    close: async () => {
      await stopBackups?.();
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeIdleConnections();
        setTimeout(() => server.closeAllConnections(), 3000).unref();
      });
      db.close();
      authDb.close();
    },
  };
}

/** Runs until SIGINT / SIGTERM. */
export async function runAccountsCli(onClose?: () => Promise<void>): Promise<void> {
  const service = await startAccounts(process.env);
  let closing = false;
  const stop = (): void => {
    if (closing) return;
    closing = true;
    void service
      .close()
      .then(() => onClose?.())
      .then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
