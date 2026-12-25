/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Build-time multiplayer server, e.g. wss://racing-game.fly.dev (see net/defaultServerUrl.ts). */
  readonly VITE_GAME_SERVER?: string;
  /** The accounts service, e.g. https://accounts.example.com (app/accountBoot.ts). Absent = no sign-in. */
  readonly VITE_ACCOUNTS_URL?: string;
  /** The game's new address: the old one then offers to move there (app/saveTransfer.ts). Absent = no move. */
  readonly VITE_PLAY_URL?: string;
}

/** Build-time defines (vite.config.ts, scripts/build-server.mjs via scripts/buildInfo.mjs); read through src/buildInfo.ts. */
declare const __APP_VERSION__: string;
declare const __APP_COMMIT__: string;
declare const __APP_BUILT__: string;
