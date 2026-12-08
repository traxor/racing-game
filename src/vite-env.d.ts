/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Build-time multiplayer server, e.g. wss://racing-game.fly.dev (see net/defaultServerUrl.ts). */
  readonly VITE_GAME_SERVER?: string;
}
