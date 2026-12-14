// Lobby chat model (v30): pure, DOM-free. System lines are derived on the client from consecutive lobby states (nobody can
// fake one: they never come from a player message), merged with the network lines, filtered by the local mute list and
// capped at 100. Also the chat placement rule (panel under the rail, or a drawer when the column is too short) and the
// unread count. `ChatFeed` is the small stateful holder the menu keeps while an online session lasts.
import type { ChatLine, LobbyInfo, LobbyPlayer } from "../../net/protocol";

/** Rows kept (network lines + system lines + notes). */
export const CHAT_ROW_CAP = 100;

export type SysKind = "join" | "leave" | "host" | "track" | "laps" | "bots" | "car" | "vote" | "race" | "note";

export interface SysDraft {
  kind: SysKind;
  text: string;
  /** The player the line is about (vote / car lines): a muted player's vote lines are hidden. */
  actorId: number | null;
}

export interface SysLine extends SysDraft {
  /** Increasing per feed: the key and the tie-break for lines placed after the same network line. */
  seq: number;
  /** Id of the last network chat line known when it was made: the line sits right after that one (clock-free ordering). */
  afterId: number;
  at: number;
}

export type ChatRow =
  | { type: "chat"; key: string; line: ChatLine; mine: boolean }
  | { type: "sys"; key: string; kind: SysKind; text: string };

export interface LobbyNames {
  mapName(id: string): string;
  className(c: LobbyPlayer["carClass"]): string;
}

function botSummary(l: LobbyInfo): { count: number; difficulty: string | null } {
  const bots = l.players.filter((p) => p.bot);
  return { count: bots.length, difficulty: bots[0]?.bot ?? null };
}

/** The system lines one lobby update makes (none for the first state). */
export function diffLobby(prev: LobbyInfo | null, next: LobbyInfo, names: LobbyNames): SysDraft[] {
  if (!prev) return [];
  const out: SysDraft[] = [];
  const prevById = new Map(prev.players.map((p) => [p.id, p]));
  const nextById = new Map(next.players.map((p) => [p.id, p]));
  for (const p of next.players)
    if (!prevById.has(p.id) && !p.bot) out.push({ kind: "join", text: `${p.name} joined`, actorId: p.id });
  for (const p of prev.players)
    if (!nextById.has(p.id) && !p.bot) out.push({ kind: "leave", text: `${p.name} left`, actorId: p.id });
  if (next.hostId !== prev.hostId) {
    const host = nextById.get(next.hostId);
    if (host) out.push({ kind: "host", text: `${host.name} is now the host`, actorId: host.id });
  }
  const phaseChanged = next.phase !== prev.phase;
  if (next.mapId !== prev.mapId)
    out.push({ kind: "track", text: `Track: ${names.mapName(next.mapId)}`, actorId: null });
  if (next.laps !== prev.laps) out.push({ kind: "laps", text: `Laps: ${next.laps}`, actorId: null });
  const pb = botSummary(prev);
  const nb = botSummary(next);
  if (pb.count !== nb.count || (nb.count > 0 && pb.difficulty !== nb.difficulty))
    out.push({
      kind: "bots",
      text: nb.count === 0 ? "Bots: none" : `Bots: ${nb.count} (${nb.difficulty})`,
      actorId: null,
    });
  for (const p of next.players) {
    const was = prevById.get(p.id);
    if (!was || p.bot) continue;
    if (was.carClass !== p.carClass)
      out.push({ kind: "car", text: `${p.name} switched to ${names.className(p.carClass)}`, actorId: p.id });
    // the server clears every vote when a race starts: that is not a "removed vote" for each player
    if (!phaseChanged && was.vote !== p.vote)
      out.push({
        kind: "vote",
        text: p.vote ? `${p.name} voted ${names.mapName(p.vote)}` : `${p.name} removed their vote`,
        actorId: p.id,
      });
  }
  if (phaseChanged)
    out.push({ kind: "race", text: next.phase === "race" ? "Race started" : "Race ended", actorId: null });
  return out;
}

export interface MergeOpts {
  myId: number;
  muted?: ReadonlySet<number>;
  /** Muted names (lower case): lines a muted player sent before a rejoin (another id) are hidden too. */
  mutedNames?: ReadonlySet<string>;
  cap?: number;
}

/**
 * Network lines (oldest first) and system lines merged: a system line sits right after the network line whose id is its
 * `afterId` (before any later one), several in creation order. Muted players' lines and vote lines are dropped, then the
 * newest `cap` rows (100) are kept.
 */
export function mergeChatRows(net: readonly ChatLine[], sys: readonly SysLine[], o: MergeOpts): ChatRow[] {
  const muted = o.muted;
  const sysSorted = [...sys].sort((a, b) => a.afterId - b.afterId || a.seq - b.seq);
  const rows: ChatRow[] = [];
  const pushSys = (s: SysLine): void => {
    if (muted && s.kind === "vote" && s.actorId !== null && muted.has(s.actorId)) return;
    rows.push({ type: "sys", key: `s${s.seq}`, kind: s.kind, text: s.text });
  };
  let si = 0;
  for (const line of net) {
    while (si < sysSorted.length && sysSorted[si]!.afterId < line.id) pushSys(sysSorted[si++]!);
    if (line.from !== o.myId && (muted?.has(line.from) || o.mutedNames?.has(muteKey(line.name)))) continue;
    rows.push({ type: "chat", key: `c${line.id}`, line, mine: line.from === o.myId });
  }
  while (si < sysSorted.length) pushSys(sysSorted[si++]!);
  const cap = o.cap ?? CHAT_ROW_CAP;
  return rows.length > cap ? rows.slice(rows.length - cap) : rows;
}

/** Chat lines of other players after the row `lastSeenKey` (all of them when it is null or gone): the drawer's badge. */
export function unreadCount(rows: readonly ChatRow[], lastSeenKey: string | null): number {
  let start = 0;
  if (lastSeenKey !== null) {
    const i = rows.findIndex((r) => r.key === lastSeenKey);
    if (i >= 0) start = i + 1;
  }
  let n = 0;
  for (let i = start; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.type === "chat" && !r.mine) n++;
  }
  return n;
}

/** "99+" for the badge. */
export function unreadLabel(n: number): string {
  return n > 99 ? "99+" : String(n);
}

/** Does the chat fit under the rail (panel) or does it become a drawer? The chat needs `chatMinPx` after the rail's `railMinPx`. */
export function chatPlacement(columnHeightPx: number, railMinPx: number, chatMinPx: number): "panel" | "drawer" {
  return Number.isFinite(columnHeightPx) && columnHeightPx - railMinPx >= chatMinPx ? "panel" : "drawer";
}

/** The chat panel's height in the panel placement: what the rail leaves, up to 45% of the column, never below its minimum. */
export function chatPanelHeight(columnHeightPx: number, railMinPx: number, chatMinPx: number): number {
  return Math.max(chatMinPx, Math.min(columnHeightPx - railMinPx, columnHeightPx * 0.45));
}

/** The key a mute is kept under besides the player id: the name, so a muted player stays muted after a rejoin. */
export function muteKey(name: string): string {
  return name.trim().toLowerCase();
}

/** The chat state an online session keeps (lines of the network live in the NetClient): system lines, the mute list,
 *  the draft and where the reader is. */
export class ChatFeed {
  draft = "";
  /** Selection of the input, so a re-render can put the caret back. */
  draftSel: [number, number] = [0, 0];
  readonly muted = new Set<number>();
  /** Names muted in this online session (muteKey): a rejoin gets a new id but stays muted. */
  readonly mutedNames = new Set<string>();
  /** The reader is at the bottom of the list (new lines follow), else the "new messages" pill shows. */
  stickToBottom = true;
  scrollTop = 0;
  /** The row the reader has seen last (the drawer's unread badge counts after it). */
  lastSeenKey: string | null = null;
  /** The newest row the chat list showed (a rebuilt view tells which rows are new). */
  renderedKey: string | null = null;
  /** An IME composition is running in the input: the menu must not re-render under it. */
  composing = false;
  /** Set by the menu: called when a composition ends (a re-render was held back meanwhile). */
  onComposeEnd: (() => void) | null = null;
  private prev: LobbyInfo | null = null;
  private lines: SysLine[] = [];
  private seq = 0;
  private lastRateAt = 0;
  private sawRace = false;

  /** A new lobby state: appends its system lines; returns how many. `netLastId` = id of the newest network line. */
  feedLobby(lobby: LobbyInfo, netLastId: number, now: number, names: LobbyNames): number {
    const drafts = diffLobby(this.prev, lobby, names);
    // a race we took part in (the lobby state was not updated meanwhile): the first state after it says it ended
    if (this.sawRace && lobby.phase === "lobby" && !drafts.some((d) => d.kind === "race"))
      drafts.push({ kind: "race", text: "Race ended", actorId: null });
    this.sawRace = false;
    for (const d of drafts) this.add(d, netLastId, now);
    this.prev = lobby;
    return drafts.length;
  }

  /** The player's own race started (the lobby is not rendered while it runs). */
  noteRaceStarted(netLastId: number, now: number): void {
    if (this.sawRace) return;
    this.sawRace = true;
    this.add({ kind: "race", text: "Race started", actorId: null }, netLastId, now);
    if (this.prev) this.prev = { ...this.prev, phase: "race" };
  }

  /** The "chatting too fast" refusal at `at` (ms): a grey line once per refusal. */
  noteRateLimit(at: number, netLastId: number): boolean {
    if (at === 0 || at === this.lastRateAt) return false;
    this.lastRateAt = at;
    this.add({ kind: "note", text: "You are chatting too fast", actorId: null }, netLastId, at);
    return true;
  }

  /** Mutes (true) or unmutes (false) a player: by id and, when given, by name. */
  toggleMute(id: number, name?: string): boolean {
    const key = name !== undefined ? muteKey(name) : null;
    if (this.muted.has(id) || (key !== null && this.mutedNames.has(key))) {
      this.muted.delete(id);
      if (key !== null) this.mutedNames.delete(key);
      return false;
    }
    this.muted.add(id);
    if (key) this.mutedNames.add(key);
    return true;
  }

  /** The lobby's players that are muted now: a muted id, or a muted name (a rejoin); adds such ids to the id set. */
  syncMuted(players: readonly { id: number; name: string }[]): ReadonlySet<number> {
    for (const p of players) if (this.mutedNames.has(muteKey(p.name))) this.muted.add(p.id);
    return this.muted;
  }

  rows(net: readonly ChatLine[], myId: number): ChatRow[] {
    return mergeChatRows(net, this.lines, { myId, muted: this.muted, mutedNames: this.mutedNames });
  }

  private add(d: SysDraft, afterId: number, at: number): void {
    this.lines.push({ ...d, seq: ++this.seq, afterId, at });
    if (this.lines.length > CHAT_ROW_CAP) this.lines.splice(0, this.lines.length - CHAT_ROW_CAP);
  }
}
