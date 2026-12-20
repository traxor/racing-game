// Race setup view (v30): the one screen of single player and the online lobby, drawn from the pure SetupModel. Three
// columns: tracks (a scrolling rail, the chat under it online), the car (turntable stage, class arrows, paint, stats) and
// the race settings above the field. The menu re-renders the whole screen on each state change; everything that must
// outlive that (rail scroll, last selected track, the open drawer, the chat draft) lives in SetupViewState / ChatFeed,
// which the menu keeps. See docs/PLAN-v30-ui.md.
import { BOT_DIFFICULTIES } from "../../ai/types";
import type { BotDifficulty } from "../../ai/types";
import { MAX_LAPS } from "../../net/protocol";
import type { GameMode } from "../../arena/arenaSetup";
import { TUNING } from "../../config/tuning";
import { CAR_CLASSES } from "../../vehicle/CarClass";
import type { CarClassId } from "../../vehicle/CarClass";
import { AVATAR_GROUPS, avatarLabel, avatarImg } from "../../race/avatars";
import { pingTier } from "../hud/scoreboardModel";
import { h } from "./dom";
import { CAR_CLASS_INFO } from "./menuLogic";
import { garageStatRows, garageStage, linearToCss, scrollingList } from "./garageView";
import { ChatPanel } from "./chatPanel";
import type { ChatSource } from "./chatPanel";
import { ChatFeed, chatPanelHeight, chatPlacement, unreadCount, unreadLabel } from "./chatModel";
import type { ChatRow } from "./chatModel";
import { layoutTier } from "./layoutTier";
import {
  initialStepTab,
  reachStep,
  stepIndex,
  stepLabel,
  stepPrimary,
  stepRole,
  stepTabAfter,
  stepTabEnabled,
  TRACK_SORTS,
} from "./raceSetupModel";
import type { FieldPlayerRow, SetupCar, SetupModel, TrackSort } from "./raceSetupModel";
import { segmented, stepper } from "./widgets";
import { HAZARD_ICON_INNER } from "./hazardIcons";
import { MAP_HAZARD_LABEL, type MapHazard } from "./mapCard";
import "./raceSetup.css";

/** The rail keeps at least the header, the selected row and three compact rows (the fallback when nothing is measurable, em). */
export const RAIL_MIN_EM = 21;
/** The chat needs its header, 3 lines and the input (em); the quick chips show from CHAT_CHIPS_EM up. */
export const CHAT_MIN_EM = 10;
export const CHAT_CHIPS_EM = 12.5;
const SELECT_DEBOUNCE_MS = 140;
const TOAST_MS = 4000;

export type SetupTab = "track" | "car" | "field" | "chat";

/** View state that outlives a re-render (the menu owns one per screen session). */
export class SetupViewState {
  railScrollTop = 0;
  /** The track that was selected when the rail last scrolled to it: a different one scrolls it into view. */
  lastSelectedId: string | null = null;
  drawerOpen = false;
  tab: SetupTab = "track";
  /** Compact (phone) steps: the furthest of Track (0) / Car (1) / Field (2) the player has reached on this screen. */
  furthest = 0;
  /** The viewer's role when the view last built (guest -> host mid-lobby switches to the host rules in place). */
  role: "offline" | "host" | "guest" | null = null;
  /** The field row whose "more" menu (Mute, Make host) is open: survives a re-render. */
  menuFor: number | null = null;
  /** The avatar picker is open. */
  avatarOpen = false;
}

export interface SetupActions {
  back(): void;
  pickTrack(id: string): void;
  vote(id: string): void;
  /** Orders the track rail (a local view choice, saved in the settings). Absent: no sort switch. */
  setSort?(sort: TrackSort, desc: boolean): void;
  pickMostVoted(): void;
  setLaps(n: number): void;
  /** v40 battle arena (offline, preview on): the Mode row and the arena options. Absent: no Mode row. */
  setMode?(mode: GameMode): void;
  setLives?(n: number): void;
  setDuration?(s: number): void;
  setBots(n: number): void;
  /** Offline: removes the bot at this position among the bots (the others keep their names). Absent: setBots(count - 1). */
  removeBot?(pos: number): void;
  setDifficulty(d: BotDifficulty): void;
  /** Offline: the Upgrades toggle (the row shows only when the model's `settings.upgrades` is not null). */
  setUpgrades?(on: boolean): void;
  addBot(): void;
  carChange(classId: CarClassId): void;
  setDefault(): void;
  /** Opens the garage's Style tab for this car (paint, finish, livery, rims, tint); looks are saved there. */
  customize(): void;
  /** Picks the local player's avatar (saved at once; online sent to the server). */
  setAvatar(av: string): void;
  start(): void;
  spectate(): void;
  prefetch(id: string): void;
  drag(rad: number): void;
  toggleMute(id: number): void;
  tutorial(): void;
  dismissTutorial(): void;
}

export interface ChatBinding {
  feed: ChatFeed;
  source: ChatSource;
}

export interface SetupParams {
  model: SetupModel;
  car: SetupCar;
  /** SVG path (0..100 box) and start point of a track's outline, null = none. */
  outline(id: string): { d: string; start: [number, number] } | null;
  state: SetupViewState;
  chat: ChatBinding | null;
  notice?: string | null;
  /** Shows the slim "New here?" banner. */
  tutorialBanner?: boolean;
  actions: SetupActions;
  /** Host: the "Make host" controls of a player row (the menu owns the confirm state). */
  giveHostControls?(id: number, name: string): HTMLElement[];
  touch: boolean;
  /** The layout changed (resize, compact switch, chat moved): the menu re-frames the turntable. */
  onLayout?(): void;
  /** v0.48 online lobby: the server starts the next race by itself at `at` (performance.now() ms; `NetClient.nextRaceAt`).
   *  The host also gets a Cancel button (`cancel` = `NetClient.cancelNextRace`). Absent: no countdown. */
  nextRace?: { at: number; host: boolean; cancel(): void } | null;
}

/** "Next race starts in N s" (+ Cancel for the host), ticking until it leaves the document; null element when none. */
function buildNextRaceCountdown(nr: SetupParams["nextRace"] | null): HTMLElement | null {
  if (!nr) return null;
  const label = h("span", { class: "rs-next-race-text", role: "timer", "aria-live": "off" });
  const wrap = h("span", { class: "rs-next-race" }, label);
  if (nr.host) {
    const cancel = h(
      "button",
      { class: "btn rs-next-race-cancel", type: "button", "data-fid": "cancel-next" },
      "Cancel",
    );
    cancel.addEventListener("click", () => nr.cancel());
    wrap.append(cancel);
  }
  const tick = (): void => {
    const left = Math.max(0, Math.ceil((nr.at - performance.now()) / 1000));
    label.textContent = left > 0 ? `Next race starts in ${left} s` : "Starting the next race...";
    if (left > 0 && (wrap.isConnected || !wrap.parentNode)) setTimeout(tick, 250);
  };
  tick();
  return wrap;
}

export interface SetupHandle {
  el: HTMLElement;
  /** After the element is in the document: scroll, measure, place the chat. */
  mounted(): void;
  dispose(): void;
  /** Up / down / LB / RB with the rail focused: moves the selection (host / offline) or the focus (guest). */
  railStep(delta: -1 | 1): void;
  /** LB / RB: the car class when the car column has focus, else the rail. */
  bumper(delta: -1 | 1): void;
  /** Pad View: focus the chat input (opens the drawer). */
  focusChat(): boolean;
  chatInputFocused(): boolean;
  blurChat(): void;
  /** Puts the caret of the (rebuilt) chat input back where the draft had it. */
  restoreChatCaret(): void;
  /** Esc: closes an open row menu or chat drawer; true when it did. */
  closeDrawer(): boolean;
  /** Left / right from a rail row or the car arrows: jumps between the columns; true when it moved focus. */
  columnMove(dir: "left" | "right"): boolean;
  /** The centre column's rect (the turntable car sits in it). */
  centerRect(): DOMRect | null;
}

// ------------------------------------------------------------------ small helpers

const SVG_NS = "http://www.w3.org/2000/svg";
/** Phone steps: Start ignores taps this soon after Next moved to the last step (a double tap must not start the race). */
const STEP_TAP_GUARD_MS = 600;

function svg(tag: string, attrs: Record<string, string>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function outlineSvg(o: { d: string; start: [number, number] } | null, cls: string): SVGElement {
  const s = svg("svg", { viewBox: "0 0 100 100", class: cls, "aria-hidden": "true", focusable: "false" });
  if (!o) return s;
  s.append(
    svg("path", {
      d: o.d,
      class: "rs-outline-path",
      fill: "none",
      "stroke-linejoin": "round",
      "stroke-linecap": "round",
    }),
    svg("circle", { cx: String(o.start[0]), cy: String(o.start[1]), r: "4.5", class: "rs-outline-start" }),
  );
  return s;
}

/** The track sort switch: Default and the three sorts. A sort's button shows an arrow for its direction (▲ ascending:
 *  easiest / shortest first; ▼ descending); a click on a sort starts it ascending, a click on the active sort flips
 *  it. Default has no direction. */
function buildSortBar(sort: TrackSort, desc: boolean, pick: (sort: TrackSort, desc: boolean) => void): HTMLElement {
  const group = h("div", { class: "seg rs-sort-seg", role: "radiogroup", "aria-label": "Sort tracks" });
  for (const opt of TRACK_SORTS) {
    const on = opt.value === sort;
    const directed = opt.value !== "default";
    const arrow = on && directed ? (desc ? "\u25bc" : "\u25b2") : null;
    const dirWord = desc ? "descending" : "ascending";
    const b = h(
      "button",
      {
        class: `seg-btn${on ? " seg-btn--on" : ""}`,
        type: "button",
        role: "radio",
        "aria-checked": String(on),
        "data-fid": `track-sort:${opt.value}`,
        ...(arrow
          ? {
              "aria-label": `${opt.label}, ${dirWord}`,
              title: `${opt.label}, ${dirWord} \u00b7 click for ${desc ? "ascending" : "descending"}`,
            }
          : directed
            ? { title: `Sort by ${opt.label.toLowerCase()}` }
            : {}),
      },
      opt.label,
      arrow ? h("span", { class: "rs-sort-arrow", "aria-hidden": "true" }, arrow) : null,
    );
    b.addEventListener("click", () => {
      if (on && !directed) return;
      pick(opt.value, on ? !desc : false);
    });
    group.append(b);
  }
  return h(
    "div",
    { class: "rs-rail-sort" },
    h("span", { class: "rs-sort-label", "aria-hidden": "true" }, "Sort"),
    group,
  );
}

/** The hazard icons of a map card (v31 WP14): one small svg per hazard, the label as its title. With `max`, a longer list
 *  shows `max - 1` icons and a "+N" count (the folded rows of the rail: the map's name keeps the room). */
function hazardStrip(hazards: readonly MapHazard[], cls: string, max = Infinity): HTMLElement | null {
  if (hazards.length === 0) return null;
  const strip = h("span", {
    class: cls,
    role: "img",
    "aria-label": hazards.map((k) => MAP_HAZARD_LABEL[k]).join(", "),
  });
  const shown = hazards.length > max ? hazards.slice(0, max - 1) : hazards;
  for (const k of shown) {
    const s = svg("svg", {
      viewBox: "0 0 24 24",
      class: `rs-hz rs-hz--${k}`,
      "aria-hidden": "true",
      focusable: "false",
    });
    s.innerHTML = HAZARD_ICON_INNER[k];
    const t = svg("title", {});
    t.textContent = MAP_HAZARD_LABEL[k];
    s.prepend(t);
    strip.append(s);
  }
  if (shown.length < hazards.length)
    strip.append(h("span", { class: "rs-hz-more" }, `+${hazards.length - shown.length}`));
  return strip;
}

function lockIcon(): SVGElement {
  const s = svg("svg", { viewBox: "0 0 16 16", class: "rs-lock", "aria-hidden": "true", focusable: "false" });
  s.append(
    svg("rect", { x: "3", y: "7", width: "10", height: "7", rx: "1.5", fill: "currentColor" }),
    svg("path", { d: "M5 7V5a3 3 0 0 1 6 0v2", fill: "none", stroke: "currentColor", "stroke-width": "1.6" }),
  );
  return s;
}

/** A player's colour as a readable text colour on the dark panels (dark paints are lightened). */
export function readableCss(linear: readonly [number, number, number]): string {
  const css = linearToCss(linear);
  const c = [1, 3, 5].map((i) => parseInt(css.slice(i, i + 2), 16));
  const lum = (0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!) / 255;
  if (lum >= 0.45) return css;
  const t = (0.45 - lum) / (1 - lum);
  const m = c.map((v) => Math.round(v + (255 - v) * Math.min(1, t + 0.1)));
  return `rgb(${m[0]}, ${m[1]}, ${m[2]})`;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ------------------------------------------------------------------ the view

export function buildRaceSetup(p: SetupParams): SetupHandle {
  const { model, actions, state } = p;
  // phone steps: a guest cannot start anything, so no gating and the player list first; a new host keeps the tab they are on
  const role = stepRole(model);
  const gated = role !== "guest";
  if (state.role === null) {
    if (role === "guest") state.tab = initialStepTab(role);
  } else if (state.role === "guest" && role !== "guest") state.furthest = Math.max(0, stepIndex(state.tab));
  state.role = role;
  const colorOfId = new Map<number, string>();
  for (const r of model.field) if (r.kind === "player" && !r.bot) colorOfId.set(r.id, readableCss(r.color));

  // ---- left column: the rail
  const railList = h("div", {
    class: "rs-rail-list",
    role: "radiogroup",
    "aria-label": "Track",
    "data-own-scroll": "", // SetupViewState.railScrollTop + scrollRail keep its place (MenuUi leaves it alone)
  });
  const selectedRow = model.rail.find((r) => r.selected);
  let selectTimer: ReturnType<typeof setTimeout> | null = null;
  for (const r of model.rail) {
    const dots =
      r.votes.length > 0
        ? h(
            "span",
            { class: "rs-votes", title: `Votes: ${r.votes.map((v) => v.name).join(", ")}` },
            ...r.votes.slice(0, 3).map((v) => {
              const d = h("span", { class: "rs-vdot" });
              d.style.background = linearToCss(v.color);
              return d;
            }),
            r.votes.length > 3 ? h("span", { class: "rs-vmore" }, `+${r.votes.length - 3}`) : null,
          )
        : null;
    const badge = r.dev
      ? h("span", { class: "badge badge--dev" }, "DEV")
      : h("span", { class: `badge badge--${r.difficulty}` }, r.difficulty);
    const tag = r.mostVoted
      ? h(
          "span",
          { class: "rs-mosttag", title: "Most votes" },
          h("span", { class: "rs-mt-long" }, "Most votes"),
          h("span", { class: "rs-mt-star", "aria-hidden": "true" }, "\u2605"),
        )
      : null;
    const outline = outlineSvg(p.outline(r.id), r.selected ? "rs-outline rs-outline--big" : "rs-outline");
    const body = r.selected
      ? h(
          "span",
          { class: "rs-sel-body" },
          h(
            "span",
            { class: "rs-sel-top" },
            h("span", { class: "rs-row-name rs-row-name--sel", title: r.name }, r.name),
            dots,
            badge,
          ),
          h(
            "span",
            { class: "rs-sel-meta" },
            h(
              "span",
              { class: "rs-sel-meta-text" },
              r.arena
                ? `${r.sizeLabel} · ${r.lengthText} · no laps`
                : `${r.sizeLabel} · ${r.lengthText} · ${r.lapText} per lap · Best `,
              r.arena ? null : h("b", {}, r.bestText),
            ),
            tag,
          ),
          hazardStrip(r.hazards, "rs-hazards rs-hazards--sel"),
          h("span", { class: "rs-sel-blurb" }, r.blurb),
          r.credit ? h("span", { class: "rs-sel-credit" }, r.credit) : null,
        )
      : h(
          "span",
          { class: "rs-row-main" },
          h("span", { class: "rs-row-name", title: r.name }, r.name),
          hazardStrip(r.hazards, "rs-hazards", 3),
          tag ??
            h(
              "span",
              { class: "rs-row-len", title: r.arena ? r.sizeLabel : `${r.sizeLabel} · ${r.lapText} per lap` },
              `${r.sizeLabel} ·${r.lengthText}`,
            ),
          dots,
          badge,
        );
    const row = h(
      "button",
      {
        class: `rs-row${r.selected ? " rs-row--sel" : ""}`,
        type: "button",
        role: "radio",
        "aria-checked": String(r.selected),
        title: r.mostVoted ? `${r.name} \u00b7 Most votes` : r.name,
        "data-fid": `map:${r.id}`,
        ...(r.selected && r.blurb ? { "aria-description": r.blurb } : {}),
        "data-map": r.id,
        disabled: model.railClick === "none",
      },
      outline,
      body,
    );
    row.addEventListener("pointerenter", () => actions.prefetch(r.id));
    row.addEventListener("focus", () => actions.prefetch(r.id));
    row.addEventListener("click", () => {
      if (model.railClick === "select") actions.pickTrack(r.id);
      else if (model.railClick === "vote") actions.vote(r.id);
    });
    railList.append(row);
  }
  railList.addEventListener("scroll", () => (state.railScrollTop = railList.scrollTop));

  // the space is reserved for a lobby host (disabled until a vote differs from the pick), so votes never move the header
  const pickMost =
    model.online && model.railClick === "select"
      ? h(
          "button",
          {
            class: "btn rs-pickmost",
            type: "button",
            "data-fid": "pick-most",
            disabled: !model.canPickMostVoted,
            title: "Pick the most voted track",
            "aria-label": "Pick most voted track",
          },
          h("span", { class: "rs-pm-long" }, "Pick most voted"),
          h("span", { class: "rs-pm-short" }, "Pick \u2605"),
        )
      : null;
  pickMost?.addEventListener("click", () => actions.pickMostVoted());
  const sortBar = actions.setSort
    ? buildSortBar(model.sort, model.sortDesc, (sort, desc) => {
        // the new order scrolls the selected track to the top
        state.lastSelectedId = null;
        state.railScrollTop = 0;
        actions.setSort?.(sort, desc);
      })
    : null;
  const railPanel = h(
    "section",
    { class: "panel rs-rail" },
    h(
      "div",
      { class: "rs-rail-head" },
      h("span", { class: "section-label" }, `Tracks · ${model.rail.length}`),
      model.railHint ? h("span", { class: "rs-rail-hint" }, model.railHint) : null,
      pickMost,
    ),
    sortBar,
    // the scroll cues of the garage lists: the edge with more tracks fades and shows a "▼ 5 more" pill
    scrollingList(railList, true, "rs-rail-wrap"),
  );
  const chatSlot = h("div", { class: "rs-chat-slot" });
  const left = h("section", { class: "rs-left" }, railPanel, chatSlot);

  // ---- centre column: the stage (the turntable shows through) and the car controls
  const stage = garageStage((rad) => actions.drag(rad));
  stage.classList.add("rs-stage");
  const classIdx = CAR_CLASSES.indexOf(p.car.classId);
  const info = CAR_CLASS_INFO[p.car.classId];
  const arrow = (delta: -1 | 1): HTMLButtonElement => {
    const b = h(
      "button",
      {
        class: "rs-arrow",
        type: "button",
        "aria-label": delta < 0 ? "Previous car" : "Next car",
        "data-fid": delta < 0 ? "car:prev" : "car:next",
        disabled: !model.carEditable,
      },
      delta < 0 ? "‹" : "›",
    );
    b.addEventListener("click", () => stepCar(delta));
    return b;
  };
  const stepCar = (delta: -1 | 1): void => {
    if (!model.carEditable) return;
    const next = CAR_CLASSES[(classIdx + delta + CAR_CLASSES.length) % CAR_CLASSES.length]!;
    actions.carChange(next);
  };
  const defaultBox = !model.carEditable
    ? h("span", { class: "rs-default-note" }, "The car cannot change during a race")
    : p.car.isDefault
      ? h("span", { class: "rs-default-tag", title: "This is your default car (Garage)" }, "Default car")
      : (() => {
          const b = h(
            "button",
            { class: "btn btn--ghost rs-setdefault", type: "button", "data-fid": "set-default" },
            "Set as default",
          );
          b.addEventListener("click", () => actions.setDefault());
          return b;
        })();
  // the paint and the whole style are edited in the garage (the Style tab), not here
  const customizeBtn = h(
    "button",
    {
      class: "btn btn--ghost rs-customize",
      type: "button",
      "data-fid": "car:customize",
      title: "Paint, finish, livery and rims of this car",
    },
    "Customize",
  );
  customizeBtn.addEventListener("click", () => actions.customize());
  const carBox = h(
    "div",
    { class: "rs-car" },
    h(
      "div",
      { class: "rs-car-nav" },
      arrow(-1),
      h(
        "div",
        { class: "rs-car-title" },
        h("div", { class: "rs-car-name" }, info.name),
        h("div", { class: "rs-car-role" }, `${info.tagline} · ${classIdx + 1} of ${CAR_CLASSES.length}`),
      ),
      arrow(1),
    ),
    garageStatRows(p.car.classId),
    h("div", { class: "rs-default" }, model.carEditable ? customizeBtn : null, defaultBox),
  );
  const center = h("section", { class: "rs-center" }, stage, carBox);

  // ---- right column: race settings above the field
  const s = model.settings;
  const lockRow = (label: string, value: string): HTMLElement =>
    h(
      "div",
      { class: "rs-set-row rs-set-row--locked" },
      h("span", { class: "opt-label" }, label),
      h("span", { class: "rs-set-value" }, lockIcon(), value),
    );
  const raceRows: HTMLElement[] = [];
  if (s.editable || s.botsEditable) {
    const arena = s.arena;
    if (arena && actions.setMode)
      raceRows.push(
        h(
          "div",
          { class: "rs-set-row" },
          h("span", { class: "opt-label" }, "Mode"),
          segmented<GameMode>({
            fid: "mode",
            label: "Game mode",
            options: [
              { value: "race", label: "Race" },
              { value: "lastStanding", label: "Last standing" },
              { value: "koRace", label: "KO race" },
            ],
            value: arena.mode,
            onPick: (m) => actions.setMode?.(m),
          }),
        ),
      );
    if (arena && arena.mode === "lastStanding" && actions.setLives)
      raceRows.push(
        h(
          "div",
          { class: "rs-set-row" },
          h("span", { class: "opt-label" }, "Lives"),
          stepper({
            fid: "lives",
            label: "lives",
            min: TUNING.arena.livesMin,
            max: TUNING.arena.livesMax,
            value: arena.lives,
            onChange: (n) => actions.setLives?.(n),
          }),
        ),
      );
    else if (arena && arena.mode === "koRace" && actions.setDuration)
      raceRows.push(
        h(
          "div",
          { class: "rs-set-row" },
          h("span", { class: "opt-label" }, "Time"),
          segmented<number>({
            fid: "duration",
            label: "KO race length",
            options: [60, 120, 180, 300, 600].map((sec) => ({ value: sec, label: `${sec / 60} min` })),
            value: arena.durationS,
            onPick: (sec) => actions.setDuration?.(sec),
          }),
        ),
      );
    if (!arena || arena.mode === "race")
      raceRows.push(
        h(
          "div",
          { class: "rs-set-row" },
          h("span", { class: "opt-label" }, "Laps"),
          segmented({
            fid: "laps",
            label: "Laps",
            options: Array.from({ length: MAX_LAPS }, (_, i) => ({ value: i + 1, label: String(i + 1) })),
            value: s.laps,
            onPick: (n) => actions.setLaps(n),
          }),
        ),
      );
    raceRows.push(
      h(
        "div",
        { class: "rs-set-row" },
        h("span", { class: "opt-label" }, "Bots"),
        stepper({
          fid: "bots",
          label: "bots",
          min: 0,
          max: s.botMax,
          value: Math.min(s.botCount, s.botMax),
          onChange: (n) => actions.setBots(n),
        }),
      ),
      h(
        "div",
        { class: "rs-set-row" },
        h("span", { class: "opt-label" }, "Difficulty"),
        segmented({
          fid: "botdiff",
          label: "Bot difficulty",
          options: BOT_DIFFICULTIES.map((d) => ({ value: d, label: cap(d) })),
          value: s.botDifficulty,
          onPick: (d) => actions.setDifficulty(d),
        }),
      ),
    );
    if (s.upgrades !== null && actions.setUpgrades)
      raceRows.push(
        h(
          "div",
          { class: "rs-set-row" },
          h("span", { class: "opt-label" }, "Upgrades"),
          segmented({
            fid: "upgrades",
            label: "Upgrades",
            options: [
              { value: "on", label: "On" },
              { value: "stock", label: "Stock" },
            ],
            value: s.upgrades ? "on" : "stock",
            onPick: (v) => actions.setUpgrades?.(v === "on"),
          }),
        ),
      );
  } else {
    raceRows.push(
      lockRow("Laps", String(s.laps)),
      lockRow("Bots", s.botCount === 0 ? "None" : `${s.botCount} · ${cap(s.botDifficulty)}`),
      h("p", { class: "rs-locked-note" }, s.lockedNote ?? "Chosen by the host"),
    );
  }
  const racePanel = h("section", { class: "panel rs-race" }, h("div", { class: "section-label" }, "Race"), ...raceRows);

  const fieldList = h("ul", { class: "rs-field-list" });
  const playerRows = new Map<number, FieldPlayerRow>();
  const botTotal = model.field.filter((r) => r.kind === "player" && r.bot).length;
  let botPos = 0;
  const fieldMenu = h("div", { class: "rs-menu", role: "menu", hidden: true });
  for (const row of model.field) {
    if (row.kind === "slot") {
      if (row.action === "addBot") {
        const b = h("button", { class: "rs-slot rs-slot--add", type: "button", "data-fid": "add-bot" }, "+ Add bot");
        b.addEventListener("click", () => {
          // the button moves down a row and keeps focus; when this fills the field the new last bot's remove button takes it
          if (model.field.length + 1 >= 8) b.dataset.fid = `bot-remove:${botTotal}`;
          actions.addBot();
        });
        fieldList.append(h("li", { class: "rs-slot-li" }, b));
      } else
        fieldList.append(h("li", { class: "rs-slot-li" }, h("span", { class: "rs-slot rs-slot--open" }, "Open seat")));
      continue;
    }
    playerRows.set(row.id, row);
    const dot = h(
      row.you ? "button" : "span",
      row.you
        ? {
            class: "rs-av rs-av--btn",
            type: "button",
            "aria-haspopup": "dialog",
            "aria-expanded": String(state.avatarOpen),
            "aria-label": "Choose your avatar",
            title: "Choose your avatar",
            "data-fid": "avatar",
          }
        : { class: "rs-av", "aria-hidden": "true" },
    );
    dot.innerHTML = avatarImg(row.avatar, 28);
    dot.style.borderColor = linearToCss(row.color);
    if (row.you) dot.addEventListener("click", () => (state.avatarOpen ? closeAvatars(true) : openAvatars(true)));
    const canMute = row.canMute && p.model.online;
    const canGive = row.canGiveHost && !!p.giveHostControls;
    const more =
      canMute || canGive
        ? (() => {
            const b = h(
              "button",
              {
                class: "rs-more",
                type: "button",
                "aria-haspopup": "menu",
                "aria-expanded": String(state.menuFor === row.id),
                "aria-label": `Actions for ${row.name}`,
                title: "Actions",
                "data-fid": `more:${row.id}`,
              },
              "\u22EF",
            );
            b.addEventListener("click", () => (state.menuFor === row.id ? closeMenu(true) : openMenu(row.id, true)));
            return b;
          })()
        : null;
    const remove =
      row.bot && row.removable
        ? (() => {
            const pos = botPos;
            const b = h(
              "button",
              {
                class: "rs-remove",
                type: "button",
                "aria-label": `Remove ${row.name}`,
                title: "Remove bot",
                "data-fid": `bot-remove:${pos}`,
              },
              "\u00d7",
            );
            b.addEventListener("click", () => {
              // focus goes to the next bot's remove button (it takes this one's place), else the previous one, else "+ Add bot"
              if (pos >= botTotal - 1) b.dataset.fid = botTotal > 1 ? `bot-remove:${pos - 1}` : "add-bot";
              if (actions.removeBot) actions.removeBot(pos);
              else actions.setBots(Math.max(0, s.botCount - 1));
            });
            return b;
          })()
        : null;
    if (row.bot) botPos++;
    const botBadge = row.bot
      ? [
          h("span", { class: "badge badge--botTag", title: "Computer driver" }, "BOT"),
          h("span", { class: `badge badge--bot badge--${row.bot}`, title: `Bot (${row.bot})` }, row.bot),
        ]
      : null;
    fieldList.append(
      h(
        "li",
        { class: `rs-prow${row.you ? " rs-prow--you" : ""}` },
        dot,
        h("span", { class: "rs-pname", title: row.name }, row.name),
        row.host ? h("span", { class: "badge badge--host" }, "Host") : null,
        row.you && model.online ? h("span", { class: "badge badge--you" }, "You") : null,
        ...(botBadge ?? []),
        row.status
          ? h("span", { class: "badge badge--soon" }, row.status === "watching" ? "Watching" : "Next race")
          : null,
        row.muted ? h("span", { class: "badge badge--muted", title: "Muted" }, "Muted") : null,
        h("span", { class: "rs-pcar" }, row.carName),
        row.rttMs !== null
          ? h(
              "span",
              { class: `player-ping player-ping--${pingClass(row.rttMs)}`, title: "Server-measured ping" },
              `${row.rttMs} ms`,
            )
          : null,
        more,
        remove,
      ),
    );
  }
  const addFull =
    model.addBot.visible && !model.addBot.enabled
      ? h(
          "div",
          { class: "rs-addfull" },
          h(
            "button",
            { class: "rs-slot rs-slot--add", type: "button", disabled: true, title: model.addBot.reason ?? "" },
            "+ Add bot",
          ),
          h("span", { class: "rs-addfull-reason" }, model.addBot.reason ?? ""),
        )
      : null;
  // the avatar picker popover (filled by openAvatars)
  const avatarMenu = h("div", {
    class: "rs-menu rs-avmenu",
    role: "dialog",
    "aria-label": "Choose your avatar",
    hidden: true,
  });
  const fieldPanel = h(
    "section",
    { class: "panel rs-field" },
    h("div", { class: "section-label" }, model.fieldTitle),
    fieldList,
    addFull,
    fieldMenu,
    avatarMenu,
  );
  const right = h("section", { class: "rs-right" }, racePanel, fieldPanel);

  // ---- the avatar picker: a grid popover under the player's own avatar
  const avatarBtn = (): HTMLElement | null => fieldList.querySelector<HTMLElement>('[data-fid="avatar"]');
  function closeAvatars(refocus: boolean): void {
    state.avatarOpen = false;
    avatarMenu.hidden = true;
    avatarMenu.replaceChildren();
    const b = avatarBtn();
    b?.setAttribute("aria-expanded", "false");
    if (refocus) b?.focus();
  }
  function openAvatars(focus: boolean): void {
    const btn = avatarBtn();
    if (!btn) {
      state.avatarOpen = false;
      return;
    }
    state.avatarOpen = true;
    const mine = model.field.find((r) => r.kind === "player" && r.you);
    const current = mine && mine.kind === "player" ? mine.avatar : "";
    const items: HTMLElement[] = [];
    const nodes: HTMLElement[] = [];
    for (const g of AVATAR_GROUPS) {
      nodes.push(h("div", { class: "rs-avgroup", role: "presentation" }, g.title));
      for (const { id } of g.entries) {
        const b = h("button", {
          class: `rs-avopt${id === current ? " rs-avopt--on" : ""}`,
          type: "button",
          "aria-label": avatarLabel(id),
          "aria-pressed": String(id === current),
          title: avatarLabel(id),
          "data-fid": `avatar-opt:${id}`,
        });
        b.innerHTML = avatarImg(id, 56);
        b.addEventListener("click", () => {
          state.avatarOpen = false;
          actions.setAvatar(id);
        });
        items.push(b);
        nodes.push(b);
      }
    }
    avatarMenu.replaceChildren(...nodes);
    avatarMenu.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    const pr = fieldPanel.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    avatarMenu.style.left = `${Math.max(0, Math.min(br.left - pr.left, pr.width - avatarMenu.offsetWidth - 4))}px`;
    let top = br.bottom - pr.top + 4;
    if (top + avatarMenu.offsetHeight > pr.height) top = br.top - pr.top - avatarMenu.offsetHeight - 4;
    // keep the whole picker inside the window (it may reach above or below the field panel)
    top = Math.min(top, window.innerHeight - 8 - pr.top - avatarMenu.offsetHeight);
    top = Math.max(top, 8 - pr.top);
    avatarMenu.style.top = `${top}px`;
    if (focus) (items.find((e) => e.classList.contains("rs-avopt--on")) ?? items[0])?.focus();
  }

  // ---- the field row's menu (Mute, Make host with its confirm): one popover, its row kept in the view state
  function menuButtonOf(id: number): HTMLElement | null {
    return fieldList.querySelector<HTMLElement>(`[data-fid="more:${id}"]`);
  }
  function closeMenu(refocus: boolean): void {
    const id = state.menuFor;
    state.menuFor = null;
    fieldMenu.hidden = true;
    fieldMenu.replaceChildren();
    if (id !== null) {
      const b = menuButtonOf(id);
      b?.setAttribute("aria-expanded", "false");
      if (refocus) b?.focus();
    }
  }
  function openMenu(id: number, focus: boolean): void {
    const row = playerRows.get(id);
    const btn = menuButtonOf(id);
    if (!row || !btn) {
      state.menuFor = null;
      return;
    }
    state.menuFor = id;
    const items: HTMLElement[] = [];
    if (row.canMute && model.online) {
      const m = h(
        "button",
        { class: "btn btn--ghost rs-mi", type: "button", role: "menuitem", "data-fid": `mute:${id}` },
        row.muted ? "Unmute" : "Mute",
      );
      m.addEventListener("click", () => {
        state.menuFor = null;
        actions.toggleMute(id);
      });
      items.push(m);
    }
    if (row.canGiveHost && p.giveHostControls) items.push(...p.giveHostControls(id, row.name));
    fieldMenu.replaceChildren(...items);
    fieldMenu.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    const pr = fieldPanel.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    fieldMenu.style.right = `${Math.max(0, pr.right - br.right)}px`;
    let top = br.bottom - pr.top + 4;
    if (top + fieldMenu.offsetHeight > pr.height) top = Math.max(0, br.top - pr.top - fieldMenu.offsetHeight - 4);
    fieldMenu.style.top = `${top}px`;
    if (focus) items.find((e) => e.tagName === "BUTTON")?.focus();
  }
  // a hand-over answered Yes ends the menu (the confirm itself re-renders with the menu still open)
  fieldMenu.addEventListener(
    "click",
    (e) => {
      if ((e.target as HTMLElement).closest?.('[data-fid^="givehost-yes"]')) state.menuFor = null;
    },
    true,
  );
  const onDocPointer = (e: PointerEvent): void => {
    const t = e.target as HTMLElement | null;
    if (state.avatarOpen && !(t && (avatarMenu.contains(t) || t.closest?.(".rs-av--btn")))) closeAvatars(false);
    if (state.menuFor === null) return;
    if (t && (fieldMenu.contains(t) || t.closest?.(".rs-more"))) return;
    closeMenu(false);
  };

  // ---- chat: one panel that moves between the left column, a drawer and (compact) its own tab
  const chatPane = h("section", { class: "rs-chat-pane" });
  const drawer = h("div", { class: "rs-drawer", hidden: !state.drawerOpen });
  let chatPanel: ChatPanel | null = null;
  let placement: "panel" | "drawer" | "tab" = "panel";
  let compact = false;
  const unreadBadges: HTMLElement[] = [];
  let toastEl: HTMLElement | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  const chatBtn = model.showChat ? chatButton() : null;
  const tabBtns = new Map<SetupTab, HTMLButtonElement>();

  function chatButton(): HTMLButtonElement {
    const badge = h("span", { class: "rs-unread", hidden: true });
    badge.hidden = true;
    unreadBadges.push(badge);
    const b = h(
      "button",
      { class: "btn rs-chatbtn", type: "button", "data-fid": "chat-toggle", hidden: true },
      h("span", {}, "\u{1F4AC} Chat"),
      badge,
    );
    b.hidden = true;
    b.addEventListener("click", () => setDrawer(!state.drawerOpen));
    return b;
  }

  const chatVisible = (): boolean =>
    placement === "panel" ||
    (placement === "drawer" && state.drawerOpen) ||
    (placement === "tab" && state.tab === "field");

  function updateUnread(rows: readonly ChatRow[]): void {
    if (!p.chat) return;
    if (chatVisible() && p.chat.feed.stickToBottom && rows.length) p.chat.feed.lastSeenKey = rows[rows.length - 1]!.key;
    const n = chatVisible() ? 0 : unreadCount(rows, p.chat.feed.lastSeenKey);
    for (const b of unreadBadges) {
      b.hidden = n === 0;
      b.textContent = unreadLabel(n);
    }
  }

  function showToast(row: ChatRow | undefined): void {
    if (!row || row.type !== "chat" || !chatBtn) return;
    toastEl?.remove();
    if (toastTimer) clearTimeout(toastTimer);
    const t = row.line.t.length > 90 ? `${row.line.t.slice(0, 90)}…` : row.line.t;
    const name = h("b", {}, row.line.name);
    const c = colorOfId.get(row.line.from);
    if (c) name.style.color = c;
    toastEl = h("div", { class: "rs-toast", role: "status" }, name, " ", h("span", { dir: "auto" }, t));
    chatBtn.parentElement?.append(toastEl);
    toastTimer = setTimeout(() => {
      toastEl?.remove();
      toastEl = null;
    }, TOAST_MS);
  }

  function setDrawer(open: boolean): void {
    state.drawerOpen = open;
    drawer.hidden = !open;
    if (open) {
      toastEl?.remove();
      toastEl = null;
      chatPanel?.syncScroll();
      chatPanel?.input?.focus();
    } else if (chatPanel?.input && document.activeElement === chatPanel.input) chatBtn?.focus();
    if (p.chat) updateUnread(chatPanel?.allRows ?? []);
  }

  if (p.chat) {
    const humans = model.field.filter((r) => r.kind === "player" && !r.bot).length;
    chatPanel = new ChatPanel({
      feed: p.chat.feed,
      source: p.chat.source,
      colorOf: (id) => colorOfId.get(id) ?? null,
      humans,
      onRows: (rows, fresh) => {
        updateUnread(rows);
        if (placement === "drawer" && !state.drawerOpen)
          showToast(fresh.filter((r) => r.type === "chat" && !r.mine).pop());
      },
      onClose: () => setDrawer(false),
    });
  }

  function placeChat(to: "panel" | "drawer" | "tab"): void {
    if (!chatPanel) return;
    const el = chatPanel.el;
    const input = chatPanel.input;
    const focused = !!input && document.activeElement === input;
    const target = to === "panel" ? chatSlot : to === "drawer" ? drawer : chatPane;
    if (el.parentElement !== target) {
      target.append(el);
      if (focused) {
        input?.focus();
        chatPanel.restoreCaret();
      }
      chatPanel.syncScroll();
    }
    placement = to;
    if (to !== "drawer") {
      drawer.hidden = true;
      toastEl?.remove();
      toastEl = null;
    } else drawer.hidden = !state.drawerOpen;
    if (chatBtn) chatBtn.hidden = to !== "drawer";
    if (to !== "panel") el.style.height = "";
    updateUnread(chatPanel.allRows);
  }

  // ---- footer
  const backBtn = h(
    "button",
    { class: "btn", type: "button", "data-fid": model.online ? "leave" : "back" },
    model.online ? "Leave" : "‹ Back",
  );
  backBtn.addEventListener("click", () => actions.back());
  const footLeft = h("div", { class: "rs-foot-left" }, backBtn, chatBtn);
  const summary = h(
    "span",
    { class: "rs-summary" },
    `${selectedRow?.name ?? ""} · ${CAR_CLASS_INFO[p.car.classId].name}`,
  );
  let startEl: HTMLElement;
  const st = model.start;
  if (st.kind === "wait") {
    startEl = h("span", { class: "hint hint--foot rs-wait" }, h("b", {}, st.label), st.reason ? ` · ${st.reason}` : "");
  } else {
    const b = h(
      "button",
      {
        class: "big-btn big-btn--primary start-btn",
        type: "button",
        "data-fid": st.kind === "spectate" ? "spectate" : "start",
        "data-autofocus": st.enabled,
        disabled: !st.enabled,
      },
      h("span", { class: "big-btn-label" }, st.label),
      st.reason ? h("span", { class: "big-btn-sub" }, st.reason) : null,
    );
    b.addEventListener("click", () => {
      // compact: Start sits where Next was; a tap that lands just after the last step change is a repeat, not a start
      if (compact && performance.now() - stepChangedAt < STEP_TAP_GUARD_MS) return;
      if (st.kind === "spectate") actions.spectate();
      else actions.start();
    });
    startEl = b;
  }
  let stepChangedAt = -Infinity;
  // compact: Next buttons on steps 1-2, the real action only on the last step (updateFooter)
  const nextBtn = h(
    "button",
    { class: "big-btn big-btn--primary start-btn rs-next", type: "button", "data-fid": "step-next", hidden: true },
    h("span", { class: "big-btn-label" }, ""),
  );
  nextBtn.hidden = true;
  nextBtn.addEventListener("click", () => {
    const pr = stepPrimary(state.tab, state.furthest, gated, model.online);
    if (pr.kind === "next" || pr.kind === "back") {
      if (pr.kind === "next") state.furthest = reachStep(state.furthest, pr.to);
      stepChangedAt = performance.now();
      setTab(pr.to);
    }
  });
  const nextRaceEl = buildNextRaceCountdown(p.nextRace ?? null);
  const footer = h("footer", { class: "screen-foot rs-foot" }, footLeft, summary, nextRaceEl, nextBtn, startEl);
  function updateFooter(): void {
    const pr = stepPrimary(state.tab, state.furthest, gated, model.online);
    const showNext = compact && pr.kind !== "final";
    nextBtn.hidden = !showNext;
    startEl.hidden = showNext;
    if (pr.kind !== "final") (nextBtn.firstElementChild as HTMLElement).textContent = pr.label;
    if (showNext) nextBtn.setAttribute("data-autofocus", "");
    else nextBtn.removeAttribute("data-autofocus");
    if (showNext) startEl.removeAttribute("data-autofocus");
    else if (st.enabled && st.kind !== "wait") startEl.setAttribute("data-autofocus", "true");
    for (const [id, b] of tabBtns) {
      const ok = stepTabEnabled(id, state.furthest, gated);
      b.setAttribute("aria-disabled", String(!ok));
      b.classList.toggle("rs-tab--locked", !ok);
    }
  }

  // ---- header, banner, tabs
  const tabs = h("div", { class: "rs-tabs", role: "tablist" });
  const tabDefs: [SetupTab, string][] = [
    ["track", stepLabel("track", model.online)],
    ["car", stepLabel("car", model.online)],
    ["field", stepLabel("field", model.online)],
  ];
  for (const [id, label] of tabDefs) {
    const b = h(
      "button",
      {
        class: "rs-tab",
        type: "button",
        role: "tab",
        "data-fid": `tab:${id}`,
        "aria-selected": String(state.tab === id),
      },
      label,
    );
    if (id === "field" && model.showChat) {
      const badge = h("span", { class: "rs-unread", hidden: true });
      badge.hidden = true;
      unreadBadges.push(badge);
      b.append(badge);
    }
    b.addEventListener("click", () => {
      if (compact && !stepTabEnabled(id, state.furthest, gated)) return;
      setTab(id);
    });
    tabBtns.set(id, b);
    tabs.append(b);
  }
  function setTab(t: SetupTab): void {
    state.tab = t;
    state.furthest = reachStep(state.furthest, t);
    updateFooter();
    cols.dataset.tab = t;
    for (const [id, b] of tabBtns) b.setAttribute("aria-selected", String(id === t));
    if (t === "chat") {
      chatPanel?.syncScroll();
      if (chatPanel) updateUnread(chatPanel.allRows);
    } else if (chatPanel) updateUnread(chatPanel.allRows);
    if (t === "track") scrollRail(false);
  }

  const banner = p.tutorialBanner
    ? (() => {
        const go = h(
          "button",
          { class: "btn btn--primary rs-banner-go", type: "button", "data-fid": "tutorial-card" },
          "Tutorial",
        );
        go.addEventListener("click", () => actions.tutorial());
        const no = h(
          "button",
          { class: "btn btn--ghost rs-banner-no", type: "button", "data-fid": "tutorial-skip" },
          "Not now",
        );
        no.addEventListener("click", () => actions.dismissTutorial());
        return h(
          "div",
          { class: "rs-banner", role: "region", "aria-label": "Tutorial" },
          h("span", { class: "rs-banner-text" }, h("b", {}, "New here?"), " Take the 10-minute tutorial"),
          go,
          no,
        );
      })()
    : null;

  const cols = h("div", { class: "rs-cols", "data-tab": state.tab }, left, center, right, chatPane);
  const root = h(
    "main",
    { class: "screen rs", "data-mode": model.mode, "data-online": model.online ? "1" : "0" },
    h("header", { class: "screen-head rs-head" }, h("h2", { class: "screen-title" }, model.title), tabs),
    banner,
    p.notice ? h("p", { class: "notice rs-notice", role: "alert" }, p.notice) : null,
    cols,
    footer,
    drawer,
  );
  if (chatPanel) chatSlot.append(chatPanel.el);
  else chatSlot.hidden = true;

  // ---- layout (needs the element in the document)
  let ro: ResizeObserver | null = null;
  let disposed = false;
  const lastFocus: { left?: HTMLElement; center?: HTMLElement; right?: HTMLElement } = {};

  function layout(): void {
    const tier = layoutTier(window.innerWidth, window.innerHeight, p.touch);
    const nowCompact = tier === "compact";
    compact = nowCompact;
    root.dataset.tier = tier;
    root.dataset.compact = nowCompact ? "1" : "0";
    // phones online: Race settings move to step 1 next to the rail (step 3 is the players and the chat)
    const raceStep1 = nowCompact && model.online;
    if (raceStep1 && racePanel.parentElement !== cols) cols.insertBefore(racePanel, center);
    else if (!raceStep1 && racePanel.parentElement !== right) right.insertBefore(racePanel, right.firstChild);
    updateFooter();
    const fs = parseFloat(getComputedStyle(root).fontSize) || 14;
    if (chatPanel) {
      if (nowCompact) placeChat("tab");
      else {
        const colH = left.clientHeight;
        // the rail keeps the header, the selected row and three compact rows, measured (the selected row's height depends on its text)
        const others = railList.querySelectorAll<HTMLElement>(".rs-row:not(.rs-row--sel)");
        const selRow = railList.querySelector<HTMLElement>(".rs-row--sel");
        const rowH = others[0]?.offsetHeight ?? 2.4 * fs;
        const chrome = railPanel.offsetHeight - railList.clientHeight;
        const railMin =
          selRow && chrome > 0
            ? chrome + selRow.offsetHeight + Math.min(3, others.length) * (rowH + 0.3 * fs) + 0.7 * fs
            : RAIL_MIN_EM * fs;
        const chatMin = CHAT_MIN_EM * fs;
        const gap = 0.6 * fs;
        const place = chatPlacement(colH - gap, railMin, chatMin);
        placeChat(place);
        if (place === "panel") {
          const hpx = Math.round(chatPanelHeight(colH - gap, railMin, chatMin));
          chatPanel.el.style.height = `${hpx}px`;
          chatPanel.el.classList.toggle("rs-chat--tight", hpx < CHAT_CHIPS_EM * fs);
        }
      }
    }
    // a clamped description (short tier) stays readable: the row's title carries the full text
    const selBlurb = railList.querySelector<HTMLElement>(".rs-sel-blurb");
    const selEl = railList.querySelector<HTMLElement>(".rs-row--sel");
    if (selBlurb && selEl) {
      if (selBlurb.scrollHeight > selBlurb.clientHeight + 1) selEl.title = selBlurb.textContent ?? "";
      else selEl.removeAttribute("title");
    }
    if (state.menuFor !== null && !fieldMenu.hidden) openMenu(state.menuFor, false);
    if (state.avatarOpen && !avatarMenu.hidden) openAvatars(false);
    p.onLayout?.();
  }

  /** Scrolls the selected row into view (nearest edge, with a little margin so the expanded row shows whole). */
  function scrollRail(force: boolean): void {
    const row = railList.querySelector<HTMLElement>(".rs-row--sel");
    if (!row) return;
    const margin = 6;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    const view = railList.clientHeight;
    if (force || top < railList.scrollTop + margin) railList.scrollTop = Math.max(0, top - margin);
    else if (bottom > railList.scrollTop + view - margin) railList.scrollTop = Math.max(0, bottom - view + margin);
  }

  return {
    el: root,
    mounted(): void {
      layout();
      railList.scrollTop = state.railScrollTop;
      const sel = selectedRow?.id ?? null;
      if (sel !== state.lastSelectedId) {
        scrollRail(state.lastSelectedId === null);
        state.lastSelectedId = sel;
        state.railScrollTop = railList.scrollTop;
      }
      chatPanel?.syncScroll();
      if (document.activeElement === chatPanel?.input) chatPanel?.restoreCaret();
      if (state.menuFor !== null) openMenu(state.menuFor, false);
      if (state.avatarOpen) openAvatars(false);
      document.addEventListener("pointerdown", onDocPointer, true);
      window.visualViewport?.addEventListener("resize", onWinResize);
      root.addEventListener("focusin", onFocusIn);
      if (typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(() => {
          if (!disposed) layout();
        });
        ro.observe(left);
        ro.observe(root);
      }
      window.addEventListener("resize", onWinResize);
    },
    dispose(): void {
      disposed = true;
      ro?.disconnect();
      window.removeEventListener("resize", onWinResize);
      window.visualViewport?.removeEventListener("resize", onWinResize);
      document.removeEventListener("pointerdown", onDocPointer, true);
      chatPanel?.dispose();
      if (toastTimer) clearTimeout(toastTimer);
    },
    railStep(delta): void {
      const rows = [...railList.querySelectorAll<HTMLButtonElement>(".rs-row:not(:disabled)")];
      if (!rows.length) return;
      let i = rows.indexOf(document.activeElement as HTMLButtonElement);
      if (i < 0)
        i = Math.max(
          0,
          rows.findIndex((r) => r.classList.contains("rs-row--sel")),
        );
      const n = Math.max(0, Math.min(rows.length - 1, i + delta));
      const row = rows[n]!;
      row.focus();
      if (model.railClick === "select") {
        if (selectTimer) clearTimeout(selectTimer);
        const id = row.dataset.map;
        if (id && !row.classList.contains("rs-row--sel"))
          selectTimer = setTimeout(() => actions.pickTrack(id), SELECT_DEBOUNCE_MS);
      }
    },
    bumper(delta): void {
      if (compact) {
        const order = tabDefs.map(([id]) => id);
        const to = stepTabAfter(order, state.tab, delta, state.furthest, gated) as SetupTab;
        if (to !== state.tab) {
          setTab(to);
          tabBtns.get(to)?.focus();
        }
      } else this.railStep(delta);
    },
    columnMove(dir): boolean {
      const a = document.activeElement as HTMLElement | null;
      if (!a || compact) return false;
      const fid = a.dataset.fid ?? "";
      const first = (el: HTMLElement): HTMLElement | null =>
        el.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled)");
      const go = (el: HTMLElement | null | undefined): boolean => {
        if (!el || el.offsetParent === null) return false;
        el.focus();
        return true;
      };
      if (dir === "right") {
        if (railList.contains(a))
          return (
            go(lastFocus.center) || go(center.querySelector<HTMLElement>('[data-fid="car:next"]')) || go(first(center))
          );
        if (fid === "car:next") return go(lastFocus.right) || go(first(right));
      } else {
        if (fid === "car:prev") return go(railList.querySelector<HTMLElement>(".rs-row--sel")) || go(first(railList));
        if (right.contains(a) && !racePanel.contains(a))
          return go(lastFocus.center) || go(center.querySelector<HTMLElement>('[data-fid="car:next"]'));
      }
      return false;
    },
    focusChat(): boolean {
      if (!chatPanel?.input) return false;
      if (placement === "drawer") setDrawer(true);
      else if (placement === "tab") {
        if (!stepTabEnabled("field", state.furthest, gated)) return false;
        setTab("field");
      }
      chatPanel.input.focus();
      return true;
    },
    chatInputFocused: () => !!chatPanel?.input && document.activeElement === chatPanel.input,
    blurChat(): void {
      chatPanel?.input?.blur();
    },
    restoreChatCaret(): void {
      chatPanel?.restoreCaret();
    },
    closeDrawer(): boolean {
      if (state.avatarOpen) {
        closeAvatars(true);
        return true;
      }
      if (state.menuFor !== null) {
        closeMenu(true);
        return true;
      }
      if (placement === "drawer" && state.drawerOpen) {
        setDrawer(false);
        return true;
      }
      return false;
    },
    centerRect: () =>
      compact ? (state.tab === "car" ? stage.getBoundingClientRect() : null) : center.getBoundingClientRect(),
  };

  function onFocusIn(e: FocusEvent): void {
    const t = e.target as HTMLElement;
    if (railList.contains(t)) lastFocus.left = t;
    else if (center.contains(t)) lastFocus.center = t;
    else if (right.contains(t)) lastFocus.right = t;
  }

  function onWinResize(): void {
    if (!disposed) layout();
  }
}

const PING_CLASS: Record<string, string> = { 4: "good", 3: "ok", 2: "poor", 1: "bad" };

function pingClass(ms: number): string {
  return PING_CLASS[pingTier(ms)] ?? "bad";
}
