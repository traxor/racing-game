/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Build-time multiplayer server, e.g. wss://racing-game.fly.dev (see net/defaultServerUrl.ts). */
  readonly VITE_GAME_SERVER?: string;
}

/** Build-time defines (vite.config.ts, scripts/build-server.mjs via scripts/buildInfo.mjs); read through src/buildInfo.ts. */
declare const __APP_VERSION__: string;
declare const __APP_COMMIT__: string;
declare const __APP_BUILT__: string;
