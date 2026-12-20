// Race setup model (v30): the pure data behind the one setup screen of single player and the online lobby. Input = the
// mode, the map list, the lobby (or the offline field), the car and the votes; output = rail rows, what is editable, the
// field rows with empty slots, the Start button and whether the chat shows. No DOM: raceSetupView draws it, a unit suite
// checks it (src/debug/unitChecksSetup.ts).
import { avatarForName, isAvatarId, sanitizeAvatar } from "../../race/avatars";
import type { BotDifficulty } from "../../ai/types";
import { sameLook } from "../../vehicle/carLook";
import type { CarLook } from "../../vehicle/carLook";
import { MAX_BOTS, MAX_RACERS } from "../../race/botField";
import { MAX_PLAYERS, MIN_PLAYERS_TO_START } from "../../net/protocol";
import type { CarClassId } from "../../vehicle/CarClass";
import type { MapDefinition } from "../../maps/types";
import { isDevMap } from "../../maps";
import { CAR_CLASS_INFO, formatLength, formatTime, trackLength } from "./menuLogic";
import { MAP_SIZE_LABEL, mapCardFacts, type MapHazard } from "./mapCard";
import type { MapScale } from "../../maps/types";
import type { TrackSort } from "../../app/AppState";
import type { GameMode } from "../../arena/arenaSetup";

/** offline = single player; host / guest = an online lobby waiting to race; racing = a race runs (late joiner, host waiting). */
export type SetupMode = "offline" | "host" | "guest" | "racing";

/** What the rail needs of a map (MapDefinition boiled down; `lengthM` from trackLength). */
export interface SetupMap {
  id: string;
  name: string;
  difficulty: "easy" | "medium" | "hard";
  dev: boolean;
  lengthM: number;
  blurb: string;
  credit?: string;
  defaultLaps: number;
  /** Card facts (v31 WP14, mapCard.ts): size class, approximate lap ("~3:20") and hazard icons. */
  size: MapScale;
  lapText: string;
  hazards: readonly MapHazard[];
  /** A battle arena map (v40): no laps; listed by the arena modes only. */
  arena?: boolean;
}

export type { TrackSort };

export const TRACK_SORTS: readonly { value: TrackSort; label: string }[] = [
  { value: "default", label: "Default" },
  { value: "difficulty", label: "Difficulty" },
  { value: "length", label: "Length" },
];

export function isTrackSort(v: unknown): v is TrackSort {
  return TRACK_SORTS.some((s) => s.value === v);
}

const DIFFICULTY_ORDER: readonly SetupMap["difficulty"][] = ["easy", "medium", "hard"];

/** The maps in rail order: dev maps last (in their own order), the rest by the sort: difficulty (easy, medium, hard;
 *  the shorter lap first among equals) or lap length; ties keep the menu order. `desc` reverses it (hardest / longest
 *  first); the default order has no direction, and dev maps stay last either way. */
export function sortSetupMaps(maps: readonly SetupMap[], sort: TrackSort, desc = false): SetupMap[] {
  const dir = desc ? -1 : 1;
  const key = (m: SetupMap): number => (sort === "difficulty" ? DIFFICULTY_ORDER.indexOf(m.difficulty) : 0);
  return maps
    .map((m, i) => ({ m, i }))
    .sort((a, b) => {
      const dev = (a.m.dev ? 1 : 0) - (b.m.dev ? 1 : 0);
      if (dev !== 0 || a.m.dev || sort === "default") return dev || a.i - b.i;
      return dir * (key(a.m) - key(b.m) || a.m.lengthM - b.m.lengthM) || a.i - b.i;
    })
    .map((e) => e.m);
}

/** A map as the rail needs it. */
export function setupMapOf(m: MapDefinition): SetupMap {
  const lengthM = trackLength(m.controlPoints);
  const card = mapCardFacts(m, lengthM);
  return {
    id: m.id,
    name: m.name,
    difficulty: m.difficulty,
    dev: isDevMap(m.id),
    lengthM,
    size: card.size,
    lapText: card.lapText,
    hazards: card.hazards,
    blurb: m.blurb,
    ...(m.credit ? { credit: m.credit } : {}),
    defaultLaps: m.defaultLaps,
    ...(m.arena ? { arena: true } : {}),
  };
}

export interface SetupPlayer {
  id: number;
  name: string;
  /** Linear paint colour (the player's dot and vote colour). */
  color: readonly [number, number, number];
  carClass: CarClassId;
  /** Avatar id (absent: the avatar of the name). */
  av?: string;
  bot?: BotDifficulty;
  rttMs?: number;
  /** Racing in the running race (false: joined during it). */
  inRace: boolean;
  spectating?: boolean;
  /** The map this player voted for. */
  vote?: string;
}

export interface SetupCar {
  classId: CarClassId;
  /** The whole cosmetic look (its `paint` is the car's colour). */
  look: CarLook;
  /** The car equals the saved default (Garage). */
  isDefault: boolean;
}

export interface SetupInput {
  mode: SetupMode;
  maps: readonly SetupMap[];
  selectedMapId: string;
  laps: number;
  /** Offline: the field's bots. Online: only `difficulty` is read (what the host's next Bots change uses). */
  bots: {
    count: number;
    difficulty: BotDifficulty;
    /** offline: the bots' names (the App's); missing ones read "Bot N" */ names?: readonly string[];
  };
  /** Offline: the Upgrades toggle ("on" = your bought stages and tuned bots, else stock). Absent / null: no toggle (hidden feature, online). */
  upgrades?: boolean | null;
  /** Online lobby players (humans and bot seats). Ignored offline. */
  players: readonly SetupPlayer[];
  myId: number;
  hostId: number;
  car: SetupCar;
  /** The local player's chosen avatar id (race/avatars.ts; default avatar when absent). */
  avatar?: string;
  /** Best total time per map id for the current lap count (seconds). */
  bestTimes?: Readonly<Record<string, number>>;
  /** Player ids muted locally (their field row shows the toggle on). */
  muted?: ReadonlySet<number>;
  /** v40 battle arena (offline, debug preview): the game mode and its options; absent = the plain race setup. */
  arena?: { mode: GameMode; lives: number; durationS: number };
  /** The rail's order (a local view choice: votes and the most voted tie-break keep the menu order). Default "default". */
  sort?: TrackSort;
  /** The sort runs descending (hardest / longest first). Ignored by the default order. */
  sortDesc?: boolean;
}

export interface VoteDot {
  id: number;
  name: string;
  color: readonly [number, number, number];
}

export interface RailRow {
  id: string;
  name: string;
  /** "easy" | "medium" | "hard" (a normal map) or null for a dev map. */
  difficulty: SetupMap["difficulty"] | null;
  dev: boolean;
  lengthText: string;
  /** "Sprint" / "Circuit" / "Grand", the approximate lap ("~3:20") and the hazard icons (v31 WP14). */
  sizeLabel: string;
  lapText: string;
  /** A battle arena map: no lap time, no best time. */
  arena: boolean;
  hazards: readonly MapHazard[];
  /** m:ss.mmm, or "—" when there is none. */
  bestText: string;
  blurb: string;
  credit: string | null;
  selected: boolean;
  votes: VoteDot[];
  mostVoted: boolean;
}

export interface FieldPlayerRow {
  kind: "player";
  id: number;
  name: string;
  /** Avatar id (race/avatars.ts). */
  avatar: string;
  color: readonly [number, number, number];
  carName: string;
  you: boolean;
  host: boolean;
  bot: BotDifficulty | null;
  rttMs: number | null;
  status: "watching" | "next" | null;
  /** The host can hand the host role to this player (a human, lobby phase). */
  canGiveHost: boolean;
  /** Another human: the local mute toggle shows. */
  canMute: boolean;
  muted: boolean;
  /** A bot the viewer may remove (offline, or the lobby host outside a race): the row's × button. */
  removable: boolean;
}

export interface FieldSlotRow {
  kind: "slot";
  action: "addBot" | "open";
}

export type FieldRow = FieldPlayerRow | FieldSlotRow;

export interface StartState {
  kind: "start" | "spectate" | "wait";
  label: string;
  enabled: boolean;
  /** Why it is disabled, or a short note under an enabled one. */
  reason: string | null;
}

export interface SetupModel {
  mode: SetupMode;
  online: boolean;
  isHost: boolean;
  title: string;
  rail: RailRow[];
  /** The rail's order. */
  sort: TrackSort;
  /** The sort runs descending (always false for the default order, which has no direction). */
  sortDesc: boolean;
  /** What a click on a rail row does for this player. */
  railClick: "select" | "vote" | "none";
  railHint: string | null;
  mostVotedId: string | null;
  /** The host's "Pick most voted" button shows and works. */
  canPickMostVoted: boolean;
  settings: {
    /** Laps and bot difficulty can be changed. */
    editable: boolean;
    laps: number;
    botCount: number;
    botMax: number;
    botsEditable: boolean;
    botDifficulty: BotDifficulty;
    /** The Upgrades toggle's value; null = no toggle. */
    upgrades: boolean | null;
    /** Shown under read-only settings ("Chosen by the host"), else null. */
    lockedNote: string | null;
    /** v40: the Mode row and the arena options (offline, preview on); null = the plain race setup. */
    arena: { mode: GameMode; lives: number; durationS: number } | null;
  };
  addBot: { visible: boolean; enabled: boolean; reason: string | null };
  fieldTitle: string;
  field: FieldRow[];
  start: StartState;
  /** The car can be changed (not while a race runs). */
  carEditable: boolean;
  showChat: boolean;
}

export function sameCar(a: { classId: CarClassId; look: CarLook }, b: typeof a): boolean {
  return a.classId === b.classId && sameLook(a.look, b.look);
}

/** The map with the most votes among `rail` ids (first in rail order on a tie); null when nobody voted for a listed map. */
export function mostVotedMap(
  railIds: readonly string[],
  votes: readonly (string | undefined)[],
): { id: string; count: number } | null {
  const counts = new Map<string, number>();
  for (const v of votes) if (v && railIds.includes(v)) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: { id: string; count: number } | null = null;
  for (const id of railIds) {
    const c = counts.get(id) ?? 0;
    if (c > 0 && (!best || c > best.count)) best = { id, count: c };
  }
  return best;
}

export function buildSetupModel(input: SetupInput): SetupModel {
  const { mode } = input;
  const online = mode !== "offline";
  const racing = mode === "racing";
  const isHost = mode === "offline" || input.hostId === input.myId;
  // the default rail order is the menu order (maps/index.ts MAPS: a mixed order of sizes and settings), dev maps last;
  // votes and their tie-break go by it whatever this player's sort, so every player sees the same most voted track
  const sort = input.sort ?? "default";
  const railIds = sortSetupMaps(input.maps, "default").map((m) => m.id);
  const sortDesc = sort !== "default" && input.sortDesc === true;
  const sortedMaps = sortSetupMaps(input.maps, sort, sortDesc);
  const humans = online ? input.players.filter((p) => !p.bot) : [];
  const me = input.players.find((p) => p.id === input.myId);

  // ---- votes (online only; unknown map ids are ignored)
  const votersByMap = new Map<string, VoteDot[]>();
  if (online) {
    for (const p of input.players) {
      if (!p.vote || !railIds.includes(p.vote) || p.bot) continue;
      const list = votersByMap.get(p.vote) ?? [];
      if (list.length < MAX_PLAYERS) list.push({ id: p.id, name: p.name, color: p.color });
      votersByMap.set(p.vote, list);
    }
  }
  const top = online
    ? mostVotedMap(
        railIds,
        input.players.map((p) => (p.bot ? undefined : p.vote)),
      )
    : null;
  const mostVotedId = top?.id ?? null;
  const selectedId = railIds.includes(input.selectedMapId) ? input.selectedMapId : (railIds[0] ?? "");

  const rail: RailRow[] = sortedMaps.map((m) => {
    const best = input.bestTimes?.[m.id];
    return {
      id: m.id,
      name: m.name,
      difficulty: m.dev ? null : m.difficulty,
      dev: m.dev,
      lengthText: formatLength(m.lengthM),
      sizeLabel: m.arena ? "Arena" : MAP_SIZE_LABEL[m.size],
      lapText: m.arena ? "" : m.lapText,
      arena: m.arena === true,
      hazards: m.hazards,
      bestText: best !== undefined && Number.isFinite(best) && best > 0 ? formatTime(best) : "—",
      blurb: m.blurb,
      credit: m.credit ?? null,
      selected: m.id === selectedId,
      votes: votersByMap.get(m.id) ?? [],
      mostVoted: m.id === mostVotedId,
    };
  });

  // ---- who may do what
  const railClick: SetupModel["railClick"] =
    mode === "offline"
      ? "select"
      : mode === "host"
        ? "select"
        : mode === "racing"
          ? isHost
            ? "none"
            : "vote"
          : "vote";
  const railHint = !online ? null : railClick === "vote" ? "Click a track to vote · the host decides" : "Dots = votes";
  const canPickMostVoted = mode === "host" && mostVotedId !== null && mostVotedId !== selectedId;
  const humanCount = humans.length;
  const botSeats = online ? input.players.length - humanCount : input.bots.count;
  const totalNow = online ? input.players.length : 1 + input.bots.count;
  const botMax = online ? Math.max(0, MAX_PLAYERS - humanCount) : MAX_BOTS;
  const botsEditable = (mode === "offline" || mode === "host") && !racing;
  const settingsEditable = botsEditable;
  const full = totalNow >= (online ? MAX_PLAYERS : MAX_RACERS);
  const addEnabled = botsEditable && !full;

  // ---- field rows
  const field: FieldRow[] = [];
  if (!online) {
    field.push({
      kind: "player",
      id: input.myId,
      name: "You",
      avatar: sanitizeAvatar(input.avatar),
      color: input.car.look.paint,
      carName: CAR_CLASS_INFO[input.car.classId].name,
      you: true,
      host: false,
      bot: null,
      rttMs: null,
      status: null,
      canGiveHost: false,
      canMute: false,
      muted: false,
      removable: false,
    });
    for (let i = 0; i < Math.min(MAX_BOTS, Math.max(0, input.bots.count)); i++) {
      const botName = input.bots.names?.[i] ?? `Bot ${i + 1}`;
      field.push({
        kind: "player",
        id: -1 - i,
        name: botName,
        avatar: avatarForName(botName),
        color: [0.35, 0.37, 0.42],
        carName: "Random",
        you: false,
        host: false,
        bot: input.bots.difficulty,
        rttMs: null,
        status: null,
        canGiveHost: false,
        canMute: false,
        muted: false,
        removable: botsEditable,
      });
    }
  } else {
    for (const p of input.players.slice(0, MAX_PLAYERS)) {
      const human = !p.bot;
      field.push({
        kind: "player",
        id: p.id,
        name: p.name,
        avatar:
          p.id === input.myId && input.avatar
            ? sanitizeAvatar(input.avatar)
            : isAvatarId(p.av)
              ? p.av
              : avatarForName(p.name),
        color: p.color,
        carName: CAR_CLASS_INFO[p.carClass].name,
        you: p.id === input.myId,
        host: p.id === input.hostId,
        bot: p.bot ?? null,
        rttMs: human && p.rttMs !== undefined ? p.rttMs : null,
        status: racing && !p.inRace ? (p.spectating ? "watching" : "next") : null,
        canGiveHost: mode === "host" && human && p.id !== input.myId,
        canMute: human && p.id !== input.myId,
        muted: !!input.muted?.has(p.id),
        removable: !human && botsEditable,
      });
    }
  }
  // one row under the last racer: "+ Add bot" for whoever can add bots, else (online) one "Open seat" hint; none when full
  if (field.length < (online ? MAX_PLAYERS : MAX_RACERS)) {
    if (addEnabled) field.push({ kind: "slot", action: "addBot" });
    else if (online) field.push({ kind: "slot", action: "open" });
  }

  // ---- the Start button
  let start: StartState;
  if (mode === "offline") start = { kind: "start", label: "Start race", enabled: true, reason: null };
  else if (racing && me && !me.inRace)
    start = { kind: "spectate", label: "Spectate race", enabled: true, reason: "Watch until the next race" };
  else if (isHost && mode === "host") {
    const enough = input.players.length >= MIN_PLAYERS_TO_START;
    start = {
      kind: "start",
      label: "Start race",
      enabled: enough,
      reason: enough ? null : "Waiting for more players",
    };
  } else if (isHost) start = { kind: "start", label: "Start race", enabled: false, reason: "A race is still running" };
  else
    start = {
      kind: "wait",
      label: "Waiting for the host",
      enabled: false,
      reason: racing ? "A race is in progress. You join the next one." : null,
    };

  return {
    mode,
    online,
    isHost,
    title: online ? "Online Lobby" : "Single Player",
    rail,
    sort,
    sortDesc,
    railClick,
    railHint,
    mostVotedId,
    canPickMostVoted,
    settings: {
      editable: settingsEditable,
      laps: input.laps,
      botCount: botSeats,
      botMax,
      botsEditable,
      botDifficulty: input.bots.difficulty,
      upgrades: online ? null : (input.upgrades ?? null),
      lockedNote: settingsEditable ? null : "Chosen by the host",
      arena: input.arena ?? null,
    },
    addBot: {
      visible: botsEditable,
      enabled: addEnabled,
      reason: !botsEditable
        ? null
        : full
          ? `Field is full (${totalNow} of ${online ? MAX_PLAYERS : MAX_RACERS})`
          : null,
    },
    fieldTitle: online
      ? `Players · ${field.filter((r) => r.kind === "player").length} of ${MAX_PLAYERS}`
      : `Field · ${totalNow} of ${MAX_RACERS}`,
    field,
    start,
    carEditable: !racing,
    showChat: online,
  };
}

// ------------------------------------------------------------------ compact (phone) steps
// On a phone the three columns are steps: Track (1) -> Car (2) -> Field (3). Start (or the lobby's action) exists only on the
// last step, a step ahead is locked until it was reached, going back is always allowed. Chat is an extra tab, not a step.

export type SetupStepId = "track" | "car" | "field";
export const SETUP_STEPS: readonly SetupStepId[] = ["track", "car", "field"];
export const SETUP_STEP_LABELS: Record<SetupStepId, string> = { track: "Track", car: "Car", field: "Field" };

/** 0..2 for a step, -1 for any other tab (chat). */
export function stepIndex(tab: string): number {
  return SETUP_STEPS.indexOf(tab as SetupStepId);
}

/** The furthest step reached after the player stands on `tab` (never goes back). */
export function reachStep(furthest: number, tab: string): number {
  return Math.max(furthest, stepIndex(tab));
}

/** Who walks the steps: a guest online cannot start a race, so nothing is gated for them. */
export type StepRole = "offline" | "host" | "guest";
export function stepRole(m: { online: boolean; isHost: boolean }): StepRole {
  return !m.online ? "offline" : m.isHost ? "host" : "guest";
}
/** Phone layout: a guest opens on the player list (step 3), everyone else on Track. */
export function initialStepTab(role: StepRole): SetupStepId {
  return role === "guest" ? "field" : "track";
}
/** Tab label (no step number: the Next buttons carry the order). Step 3 reads "Players" online (the chat shares its page on phones), "Field" offline. */
export function stepLabel(id: SetupStepId, online: boolean): string {
  return id === "field" && online ? "Players" : SETUP_STEP_LABELS[id];
}
/** The tabs of the compact layout: always the three steps; chat is never a tab (it shares step 3 online). */
export function compactTabs(): readonly SetupStepId[] {
  return SETUP_STEPS;
}

/** A step tab is enabled up to the furthest step reached (all of them when not gated); non-step tabs are always enabled. */
export function stepTabEnabled(tab: string, furthest: number, gated = true): boolean {
  const i = stepIndex(tab);
  return !gated || i < 0 || i <= furthest;
}

/** LB / RB over the tab order: moves one tab, and stops at a locked step. */
export function stepTabAfter(
  order: readonly string[],
  current: string,
  delta: -1 | 1,
  furthest: number,
  gated = true,
): string {
  const i = order.indexOf(current);
  const to = order[i < 0 ? 0 : i + delta];
  return to !== undefined && stepTabEnabled(to, furthest, gated) ? to : current;
}

export type StepPrimary =
  | { kind: "next"; label: string; to: SetupStepId }
  | { kind: "final" }
  | { kind: "back"; label: string; to: SetupStepId };

/** The footer's primary action on a compact tab: Next on steps 1-2, the real action (Start / Ready / Spectate) only on step 3. */
export function stepPrimary(tab: string, furthest: number, gated = true, online = false): StepPrimary {
  if (!gated) return { kind: "final" };
  const i = stepIndex(tab);
  if (i < 0) {
    const to = SETUP_STEPS[Math.max(0, Math.min(SETUP_STEPS.length - 1, furthest))]!;
    return { kind: "back", label: `Back to ${stepLabel(to, online)}`, to };
  }
  if (i >= SETUP_STEPS.length - 1) return { kind: "final" };
  const to = SETUP_STEPS[i + 1]!;
  return { kind: "next", label: `Next: ${stepLabel(to, online)} ›`, to };
}
