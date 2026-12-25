// Settings of the accounts service (docs/PLAN-v42-accounts.md), read from the environment. Pure: throws with every problem at once.
import { isLoopbackHost } from "../net/defaultServerUrl";

export const DEFAULT_ACCOUNTS_PORT = 8790;
/** The auth secret signs cookies: a short one could be guessed. */
const MIN_SECRET = 32;

export const PROVIDER_IDS = ["google", "discord"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export interface ProviderKeys {
  clientId: string;
  clientSecret: string;
}

export interface AccountsConfig {
  host: string;
  port: number;
  /** The only site that may call the API: scheme, host and port, no path. */
  playOrigin: string;
  /** Where browsers reach this service (the OAuth callbacks start with it). */
  baseUrl: string;
  dbPath: string;
  /** Where the nightly copies go; null = none. */
  backupDir: string | null;
  authSecret: string;
  /** Only the providers that are set up. */
  providers: Partial<Record<ProviderId, ProviderKeys>>;
}

/** An origin like `https://play.example.com`; plain http only on this machine. Null when it is anything else. */
export function parseOrigin(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.pathname !== "/" || u.search || u.hash || u.username || u.password) return null;
  if (u.protocol === "https:" || (u.protocol === "http:" && isLoopbackHost(u.hostname))) return u.origin;
  return null;
}

export function parseAccountsConfig(env: Record<string, string | undefined>): AccountsConfig {
  const problems: string[] = [];
  const text = (name: string): string => env[name]?.trim() ?? "";

  const port = text("PORT") ? Number(text("PORT")) : DEFAULT_ACCOUNTS_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) problems.push("PORT is not a port number");

  const origin = (name: string, fallback: string): string => {
    const o = parseOrigin(text(name) || fallback);
    if (!o) problems.push(`${name} must be an https origin without a path (http only on localhost)`);
    return o ?? "";
  };
  const playOrigin = origin("PLAY_ORIGIN", "http://localhost:5173");
  const baseUrl = origin("BASE_URL", `http://localhost:${port}`);

  const authSecret = text("BETTER_AUTH_SECRET");
  if (authSecret.length < MIN_SECRET) problems.push(`BETTER_AUTH_SECRET needs at least ${MIN_SECRET} characters`);

  const providers: AccountsConfig["providers"] = {};
  for (const id of PROVIDER_IDS) {
    const clientId = text(`${id.toUpperCase()}_CLIENT_ID`);
    const clientSecret = text(`${id.toUpperCase()}_CLIENT_SECRET`);
    if (clientId && clientSecret) providers[id] = { clientId, clientSecret };
    else if (clientId || clientSecret) problems.push(`${id.toUpperCase()}: set both CLIENT_ID and CLIENT_SECRET`);
  }
  if (Object.keys(providers).length === 0) problems.push("no sign-in provider is set up");

  // names only, never the values: this ends up in a log
  if (problems.length > 0) throw new Error(`accounts settings: ${problems.join("; ")}`);
  return {
    host: text("HOST") || "127.0.0.1",
    port,
    playOrigin,
    baseUrl,
    dbPath: text("DB_PATH") || ".accounts/accounts.db",
    backupDir: text("BACKUP_DIR") || null,
    authSecret,
    providers,
  };
}
