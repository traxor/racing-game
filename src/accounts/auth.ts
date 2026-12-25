/// <reference types="node" />
// Sign-in with Google and Discord through Better Auth. The provider's id for the player is all we keep: we do not ask
// for the email address, and the provider's tokens and name, and the session's address and browser, never reach the database.
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import type { ClientAddressHeader } from "../server/clientAddress";
import type { AccountsConfig } from "./config";
import { AUTH_PATH } from "./httpServer";
import type { AccountsAuth } from "./httpServer";

/** Set by this server on every sign-in request, over whatever the client sent: the rate limit counts by it. */
const CLIENT_HEADER = "x-accounts-client";
const DAY_S = 86_400;

/** Written over the provider's answer. The token columns stay empty: we never call a provider after the sign-in. */
const NO_TOKENS = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
};
const NO_PROFILE = { name: "", image: null };
/** The library needs an address per user. ".invalid" can never be a real one (RFC 2606). */
const noEmail = (name: string): string => `${name}@users.invalid`;
/** What the library reads during a sign-in, in place of the address we did not ask for. */
const profileOf = (provider: string, id: string) => ({ email: noEmail(`${provider}-${id}`), emailVerified: true });

function clientAddress(req: IncomingMessage, trusted: ClientAddressHeader | null): string {
  const named = trusted === null ? undefined : req.headers[trusted];
  return (typeof named === "string" && named) || (req.socket.remoteAddress ?? "");
}

/** `db` must be a connection of its own: the library keeps transactions open across awaits. Creates its tables. */
export async function createAuth(
  config: AccountsConfig,
  db: DatabaseSync,
  trustedAddressHeader: ClientAddressHeader | null,
  /** Runs before the library changes tables that hold data. */
  beforeMigration: () => Promise<void> = () => Promise.resolve(),
): Promise<AccountsAuth> {
  const { google, discord } = config.providers;
  const auth = betterAuth({
    appName: "Lane War",
    baseURL: config.baseUrl,
    basePath: AUTH_PATH,
    secret: config.authSecret,
    database: db,
    trustedOrigins: [config.playOrigin],
    telemetry: { enabled: false },
    socialProviders: {
      ...(google
        ? {
            google: {
              ...google,
              disableDefaultScope: true,
              scope: ["openid"],
              mapProfileToUser: (p: { sub: string }) => profileOf("google", p.sub),
              includeGrantedScopes: false,
              prompt: "select_account" as const, // two people may share a browser
            },
          }
        : {}),
      ...(discord
        ? {
            discord: {
              ...discord,
              disableDefaultScope: true,
              scope: ["identify"],
              mapProfileToUser: (p: { id: string }) => profileOf("discord", p.id),
            },
          }
        : {}),
    },
    // needs a sign-in within the last day; the game's tables follow by foreign key
    user: { deleteUser: { enabled: true } },
    session: { expiresIn: 30 * DAY_S, updateAge: DAY_S },
    account: {
      accountLinking: {
        // a second provider is only ever added by a signed-in player, and the stand-in addresses always differ
        disableImplicitLinking: true,
        allowDifferentEmails: true,
      },
    },
    databaseHooks: {
      user: {
        create: {
          // random, so that a provider removed from an account does not lead back to it
          before: () => Promise.resolve({ data: { ...NO_PROFILE, email: noEmail(randomUUID()) } }),
        },
        update: { before: () => Promise.resolve({ data: NO_PROFILE }) },
      },
      account: {
        create: { before: () => Promise.resolve({ data: NO_TOKENS }) },
        update: { before: () => Promise.resolve({ data: NO_TOKENS }) },
      },
      session: { create: { before: () => Promise.resolve({ data: { ipAddress: null, userAgent: null } }) } },
    },
    rateLimit: {
      enabled: true, // the default is on in production only
      customRules: { "/sign-in/social": { window: 60, max: 20 } },
    },
    advanced: {
      cookiePrefix: "accounts",
      defaultCookieAttributes: { sameSite: "lax", httpOnly: true },
      ipAddress: { ipAddressHeaders: [CLIENT_HEADER] },
    },
    onAPIError: { errorURL: `${config.playOrigin}/` },
  });
  const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(auth.options);
  if (toBeCreated.length + toBeAdded.length > 0) await beforeMigration();
  await runMigrations();

  const handler = toNodeHandler(auth);
  return {
    handle: async (req, res) => {
      req.headers[CLIENT_HEADER] = clientAddress(req, trustedAddressHeader);
      await handler(req, res);
    },
    userOf: async (req, res) => {
      const { headers, response } = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
        returnHeaders: true,
      });
      // a session in use is renewed: its cookie must reach the browser too
      for (const cookie of headers.getSetCookie()) res.appendHeader("Set-Cookie", cookie);
      return response?.user.id ?? null;
    },
  };
}
