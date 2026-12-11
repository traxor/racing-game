// SandboxPanel: the DOM view of the debug sandbox (App.sandbox = SandboxController), docked right, F2 toggles.
// Sections: Session, Cars, Network (online), Timeline, Checks, Save / Load. Rebuilds on controller changes (structure) and
// refreshes live values at ~6 Hz without touching the DOM structure. Never takes keyboard focus away from driving:
// buttons blur after a click, typed keys in inputs never reach the game.
import type { App } from "../../app/App";
import type { CameraMode, SandboxController } from "../../app/SandboxController";
import { describeStep, isTyping, savedThisSession } from "../../app/SandboxController";
import { BOT_DIFFICULTIES } from "../../ai/types";
import { CAR_CLASSES, DEFAULT_CAR_CLASS } from "../../vehicle/CarClass";
import { DAMAGE_PARTS } from "../../vehicle/Damage";
import type { DamagePart } from "../../vehicle/Damage";
import { menuMaps } from "../../maps";
import { scenarioLibrary } from "../../sandbox/library";
import { isScenarioName } from "../../sandbox/scenario";
import type { CheckOp, DriverKind, LinkSpec, ScenarioCheck, ScenarioProbe } from "../../sandbox/scenario";
import { ITEM_IDS } from "../../types";
import type { InputState, ItemId } from "../../types";
import { h } from "../menu/dom";
import "./sandbox.css";

type Child = Node | string | null | undefined | false;
const el = (tag: keyof HTMLElementTagNameMap, cls: string, ...kids: Child[]): HTMLElement =>
  h(tag, cls ? { class: cls } : {}, ...kids);

const DRIVERS: DriverKind[] = ["viewer", "autopilot", "ai", "idle", "script"];
const OPS: CheckOp[] = ["<", "<=", ">", ">=", "==", "!=", "between"];
const SPEEDS = [0.25, 0.5, 1, 2, 4];
const HOLDS: Record<string, Partial<InputState>> = {
  throttle: { throttle: 1 },
  brake: { brake: 1 },
  "throttle + left": { throttle: 1, steer: -1 },
  "throttle + right": { throttle: 1, steer: 1 },
  "drift right": { throttle: 1, steer: 1, drift: true },
};

const fmt = (v: unknown): string =>
  typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : String(v);

interface Leaf {
  path: string;
  value: number | boolean | string;
}

/** Scalar fields of an object (one level), as probe leaves under `prefix`. */
function leavesOf(obj: unknown, prefix: string, skip: readonly string[] = []): Leaf[] {
  const out: Leaf[] = [];
  if (!obj || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (skip.includes(k)) continue;
    if (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && k !== "name"))
      out.push({ path: `${prefix}${k}`, value: v });
    else if (v === null) out.push({ path: `${prefix}${k}`, value: "null" });
  }
  return out;
}

export class SandboxPanel {
  private readonly root: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private readonly head: HTMLElement;
  private ctrl: SandboxController | null = null;
  private unsub: (() => void) | null = null;
  private shown = true;
  private readonly open = new Map<string, boolean>([
    ["session", false],
    ["cars", true],
    ["network", true],
    ["timeline", true],
    ["checks", true],
    ["save", true],
  ]);
  /** Live-value updaters registered while building; run by refresh(). */
  private dyn: (() => void)[] = [];
  private timer = 0;
  private holdName = "throttle";
  private holdSeconds = 2;
  private linkIn = new Map<number, { lag: number; jitter: number }>();
  private saveName = "";
  private message: { text: string; err: boolean } | null = null;
  private cpIndex = 1;
  private hp = 50;
  private dmgPart: DamagePart | "all" = "fl";
  private giveId: ItemId = "missile";
  private dmgPct = 70;
  private autoSpeed = 120;
  private netSeconds = 3;

  constructor(
    private readonly app: App,
    parent: HTMLElement,
  ) {
    this.root = h("div", { class: "sandbox-panel", id: "sandbox-panel" });
    this.root.hidden = true;
    this.head = el("div", "sb-head");
    this.body = h("div", { class: "sb-body" });
    this.root.append(this.head, this.body);
    parent.append(this.root);
    // typed keys stay in the panel; driving keys never see them
    this.root.addEventListener("keydown", (e) => {
      if (!isTyping(e.target)) return;
      e.stopPropagation();
      if (e.key === "Escape" || e.key === "Enter") (e.target as HTMLElement).blur();
    });
    this.root.addEventListener("keyup", (e) => {
      if (isTyping(e.target)) e.stopPropagation();
    });
    // a clicked button must not keep the focus (Space/Enter would press it again while driving)
    this.root.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest("button");
      if (b) queueMicrotask(() => b.blur());
    });
    this.root.addEventListener("change", (e) => {
      if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement)
        queueMicrotask(() => (e.target as HTMLElement).blur());
    });
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.code !== "F2" || e.repeat) return;
        e.preventDefault();
        this.shown = !this.shown;
        this.updateVisible();
      },
      true,
    );
    app.onStateChange(() => this.attach());
    this.timer = window.setInterval(() => this.refresh(), 160);
    this.attach();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.unsub?.();
    this.root.remove();
  }

  private attach(): void {
    const c = this.app.sandbox;
    if (c !== this.ctrl) {
      this.unsub?.();
      this.ctrl = c;
      this.unsub = c ? c.onChange(() => this.rebuild()) : null;
      this.message = null;
      this.saveName = c?.def.name ?? "";
      if (c) this.cpIndex = 1;
      this.rebuild();
    }
    this.updateVisible();
  }

  private updateVisible(): void {
    const s = this.app.state.kind;
    this.root.hidden = !(this.ctrl && this.shown && (s === "race" || s === "paused"));
  }

  // ------------------------------------------------------------------ building

  private rebuild(): void {
    const scroll = this.body.scrollTop;
    for (const d of this.body.querySelectorAll("details")) this.open.set(d.dataset["sec"] ?? "", d.open);
    this.dyn = [];
    const c = this.ctrl;
    if (!c || !c.ready) {
      this.head.replaceChildren();
      this.body.replaceChildren();
      return;
    }
    this.head.replaceChildren(...this.buildHead(c));
    this.body.replaceChildren(
      this.buildBar(c),
      this.section("session", "Session", this.sessionSection(c)),
      this.section("cars", "Cars", this.carsSection(c)),
      ...(c.isOnline ? [this.section("network", "Network", this.networkSection(c))] : []),
      this.section("timeline", "Timeline", this.timelineSection(c)),
      this.section("checks", "Checks", this.checksSection(c)),
      this.section("save", "Save / Load", this.saveSection(c)),
    );
    this.body.scrollTop = scroll;
    this.refresh();
  }

  private section(id: string, title: string, kids: Child[]): HTMLElement {
    const d = h("details", { "data-sec": id }, h("summary", {}, title), el("div", "sb-sec", ...kids));
    d.open = this.open.get(id) ?? true;
    return d;
  }

  private btn(label: string, onClick: () => void, cls = ""): HTMLButtonElement {
    const b = h("button", { class: `sb-btn ${cls}`.trim(), type: "button" }, label);
    b.addEventListener("click", onClick);
    return b;
  }

  private num(
    value: number,
    onCommit: (v: number) => void,
    opts: { min?: number; max?: number; step?: number; cls?: string } = {},
  ): HTMLInputElement {
    const i = h("input", {
      class: `sb-in sb-in--num ${opts.cls ?? ""}`.trim(),
      type: "number",
      value: String(value),
      autocomplete: "off",
    });
    if (opts.min !== undefined) i.min = String(opts.min);
    if (opts.max !== undefined) i.max = String(opts.max);
    i.step = String(opts.step ?? "any");
    i.addEventListener("change", () => {
      const v = Number(i.value);
      if (Number.isFinite(v)) onCommit(v);
    });
    return i;
  }

  private text(value: string, onCommit: (v: string) => void, cls = ""): HTMLInputElement {
    const i = h("input", {
      class: `sb-in ${cls}`.trim(),
      type: "text",
      value,
      autocomplete: "off",
      spellcheck: "false",
    });
    i.addEventListener("change", () => onCommit(i.value));
    return i;
  }

  private select<T extends string | number>(
    options: { value: T; label?: string }[],
    value: T,
    onPick: (v: T) => void,
  ): HTMLSelectElement {
    const s = h("select", { class: "sb-sel" });
    for (const o of options) {
      const op = h("option", { value: String(o.value) }, o.label ?? String(o.value));
      if (o.value === value) op.selected = true;
      s.append(op);
    }
    s.addEventListener("change", () => {
      const raw = s.value;
      const found = options.find((o) => String(o.value) === raw);
      if (found) onPick(found.value);
    });
    return s;
  }

  private seg<T extends string | number>(
    options: { value: T; label: string }[],
    value: T,
    onPick: (v: T) => void,
  ): HTMLElement {
    const g = el("div", "sb-seg");
    for (const o of options) {
      const b = h("button", { type: "button", class: o.value === value ? "on" : "" }, o.label);
      b.addEventListener("click", () => onPick(o.value));
      g.append(b);
    }
    return g;
  }

  private row(label: string | null, ...kids: Child[]): HTMLElement {
    return el("div", "sb-row", label ? el("span", "sb-lbl", label) : null, ...kids);
  }

  // header + bar -----------------------------------------------------------

  private buildHead(c: SandboxController): HTMLElement[] {
    const status = el("span", "sb-pill sb-pill--dim", "");
    this.dyn.push(() => {
      const r = c.runner;
      const res = r.result();
      status.className = `sb-pill ${r.done ? (res.ok ? "sb-pill--ok" : "sb-pill--bad") : "sb-pill--warn"}`;
      status.textContent = r.done ? (res.ok ? "pass" : "fail") : "running";
      if (res.checks.length === 0 && r.done) {
        status.className = "sb-pill sb-pill--dim";
        status.textContent = "done";
      }
    });
    const close = this.btn(
      "×",
      () => {
        this.shown = false;
        this.updateVisible();
      },
      "sb-btn--x",
    );
    close.title = "Hide (F2)";
    return [el("span", "sb-title", "Sandbox"), el("span", "sb-pill", c.mode), status, close];
  }

  private buildBar(c: SandboxController): HTMLElement {
    const restart = this.btn("Restart", () => void c.restart(), "");
    const rec = this.btn(
      c.recording ? "● REC" : "○ Rec",
      () => {
        c.recording = !c.recording;
        c.emit();
      },
      c.recording ? "sb-btn--on" : "",
    );
    rec.title = "While recording, every panel action becomes a step at the current race time";
    const time = el("span", "sb-time", "");
    this.dyn.push(() => {
      restart.className = `sb-btn ${c.needsNewSession ? "sb-btn--primary" : ""}`;
      restart.textContent = c.needsNewSession ? "Apply & restart" : "Restart";
      const p = c.probe;
      time.textContent = `t ${c.now().toFixed(2)} s${p ? `  ${p.phase}` : ""}`;
    });
    const kids: Child[] = [restart, rec];
    if (!c.isOnline) {
      kids.push(this.btn(c.playing ? "❚❚" : "▶", () => c.setPlaying(!c.playing)));
      kids.push(
        this.seg(
          SPEEDS.map((s) => ({ value: s, label: s === 0.25 ? "¼×" : s === 0.5 ? "½×" : `${s}×` })),
          c.speed,
          (s) => c.setSpeed(s),
        ),
      );
    }
    kids.push(time);
    return el("div", "sb-bar", ...kids);
  }

  // session ------------------------------------------------------------------

  private sessionSection(c: SandboxController): Child[] {
    const def = c.def;
    const stale = (): void => c.emit();
    const rows: Child[] = [];
    rows.push(
      this.row(
        "Mode",
        this.select([{ value: "offline" }, { value: "online" }], def.mode, (m) => {
          def.mode = m;
          if (m === "offline")
            def.steps = def.steps.filter((s) => !["link", "silence", "stall", "disconnect"].includes(s.do));
          if (m === "online") def.dummies = false;
          void c.restart();
        }),
      ),
      this.row(
        "Map",
        this.select(
          menuMaps(true).map((m) => ({ value: m.id, label: m.name })),
          def.map,
          (id) => {
            def.map = id;
            stale();
          },
        ),
      ),
      this.row(
        "Laps",
        this.num(
          def.laps ?? 1,
          (v) => {
            def.laps = Math.max(1, Math.min(20, Math.round(v)));
            stale();
          },
          { min: 1, max: 20, step: 1 },
        ),
        c.isOnline ? null : this.chk("Dummies", def.dummies ?? false, (v) => ((def.dummies = v), stale())),
        c.isOnline ? null : this.chk("Countdown", def.countdown ?? false, (v) => ((def.countdown = v), stale())),
      ),
      this.row(
        "Duration",
        this.num(
          def.duration,
          (v) => {
            def.duration = Math.max(1, Math.min(1800, v));
            c.emit();
          },
          { min: 1, max: 1800 },
        ),
        el("span", "sb-dim", "s of race time"),
      ),
    );
    rows.push(el("div", "sb-sub", "Racers (grid order)"));
    def.racers.forEach((r, i) => {
      const viewerFixed = c.isOnline && i === 0;
      const parts: Child[] = [
        el("span", "sb-dim sb-mono", `${i}`),
        this.text(r.name, (v) => ((r.name = v.slice(0, 16) || r.name), stale()), "sb-in--name"),
        this.select(
          DRIVERS.map((d) => ({ value: d })),
          viewerFixed ? "viewer" : r.driver,
          (d) => {
            if (d === "viewer") for (const o of def.racers) if (o.driver === "viewer") o.driver = "idle";
            r.driver = d;
            if (d !== "ai") delete r.difficulty;
            stale();
          },
        ),
      ];
      if (viewerFixed) (parts[2] as HTMLSelectElement).disabled = true;
      parts.push(
        this.select(
          CAR_CLASSES.map((k) => ({ value: k })),
          r.carClass ?? DEFAULT_CAR_CLASS,
          (k) => {
            if (k === DEFAULT_CAR_CLASS) delete r.carClass;
            else r.carClass = k;
            stale();
          },
        ),
      );
      if (r.driver === "ai")
        parts.push(
          this.select(
            BOT_DIFFICULTIES.map((d) => ({ value: d })),
            r.difficulty ?? "medium",
            (d) => ((r.difficulty = d), stale()),
          ),
        );
      if (r.driver === "autopilot")
        parts.push(
          this.num(r.speedKmh ?? 120, (v) => ((r.speedKmh = Math.max(10, Math.min(400, v))), stale()), {
            min: 10,
            max: 400,
          }),
          el("span", "sb-dim", "km/h"),
        );
      if (c.isOnline) {
        parts.push(
          el("span", "sb-dim", "lag"),
          this.num(r.link?.lagMs ?? 0, (v) => ((r.link = { jitterMs: 0, ...r.link, lagMs: Math.max(0, v) }), stale()), {
            min: 0,
          }),
          el("span", "sb-dim", "jit"),
          this.num(
            r.link?.jitterMs ?? 0,
            (v) => ((r.link = { lagMs: 0, ...r.link, jitterMs: Math.max(0, v) }), stale()),
            { min: 0 },
          ),
        );
      }
      const rm = this.btn(
        "×",
        () => {
          if (def.racers.length <= 1 || viewerFixed) return;
          def.racers.splice(i, 1);
          c.emit();
        },
        "sb-btn--x",
      );
      rm.disabled = def.racers.length <= 1 || viewerFixed;
      parts.push(rm);
      rows.push(el("div", "sb-row", ...parts));
    });
    rows.push(
      el(
        "div",
        "sb-row",
        this.btn("+ Add racer", () => {
          if (def.racers.length >= 8) return;
          def.racers.push({ name: `Bot ${def.racers.length + 1}`, driver: "autopilot", speedKmh: 120 });
          c.emit();
        }),
        el("span", "sb-hint", c.isOnline ? "Online: you are always racer 0." : ""),
      ),
    );
    const note = el("div", "sb-hint sb-warn", "");
    this.dyn.push(
      () => (note.textContent = c.needsNewSession ? "Session settings changed: Restart builds a new session." : ""),
    );
    rows.push(note);
    rows.push(this.chk("Show racing line (AI debug)", c.racingLineShown, (v) => c.setRacingLine(v)));
    return rows;
  }

  private chk(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
    const i = h("input", { type: "checkbox" });
    i.checked = value;
    i.addEventListener("change", () => onChange(i.checked));
    const l = h("label", { class: "sb-row" }, i, label);
    return l;
  }

  // cars ---------------------------------------------------------------------

  private carsSection(c: SandboxController): Child[] {
    const cars = c.cars();
    if (c.selected >= cars.length) c.selected = 0;
    const out: Child[] = [];
    const list = el("ul", "sb-list");
    for (const car of cars) {
      const stats = el("span", "sb-dim sb-mono", "");
      const li = h(
        "li",
        { class: `sb-item sb-item--click${car.index === c.selected ? " sb-item--sel" : ""}` },
        el("span", "sb-dim sb-mono", `#${car.index}`),
        el("span", "sb-grow", `${car.name}${car.kind === "dummy" ? " (dummy)" : ""}`),
        stats,
      );
      li.addEventListener("click", () => c.select(car.index));
      this.dyn.push(() => {
        const p = c.probe;
        const s = car.kind === "racer" ? p?.racers[car.index] : p?.dummies[car.index - c.session.racers.length];
        const d = s?.damage;
        const dm = d
          ? `  FL ${Math.round(d.fl)} FR ${Math.round(d.fr)} RL ${Math.round(d.rl)} RR ${Math.round(d.rr)} F ${Math.round(d.front)} R ${Math.round(d.rear)} E ${Math.round(d.engine)}`
          : "";
        stats.textContent = s
          ? `${Math.round(s.health)} hp  ${Math.round(s.speedKmh)} km/h  gear ${s.gear < 0 ? "R" : s.gear === 0 ? "N" : s.gear} ${Math.round(s.rpm)} rpm${s.wrecked ? "  wrecked" : ""}${dm}`
          : "";
      });
      list.append(li);
    }
    out.push(list);
    const sel = c.selected;
    const selName = cars[sel]?.name ?? `car ${sel}`;
    out.push(el("div", "sb-sub", `Selected: #${sel} ${selName}`));
    out.push(
      this.row(
        "Camera",
        this.seg<CameraMode>(
          [
            { value: "chase", label: "Chase" },
            { value: "follow", label: "Follow it" },
            { value: "free", label: "Free" },
          ],
          c.camera,
          (m) => c.setCamera(m),
        ),
      ),
    );
    if (c.camera === "free")
      out.push(el("div", "sb-hint", "WASD / QE fly, Shift fast, drag to look. The viewer car ignores keys meanwhile."));
    // teleport
    const armed = c.picking === sel;
    out.push(
      this.row(
        "Teleport",
        this.btn(
          armed ? "Click the map… (drag = heading)" : "Pick on map",
          () => (armed ? c.cancelPick() : c.armTeleport(sel)),
          armed ? "sb-btn--armed" : "",
        ),
      ),
    );
    const cpCount = Math.max(1, c.probe?.checkpointCount ?? 1);
    out.push(
      this.row(
        "To gate",
        this.num(Math.min(this.cpIndex, cpCount - 1), (v) => (this.cpIndex = Math.round(v)), {
          min: 0,
          max: cpCount - 1,
          step: 1,
        }),
        this.btn("Go", () =>
          c.act({ do: "teleport", car: sel, to: { checkpoint: Math.min(this.cpIndex, cpCount - 1) } }),
        ),
        el("span", "sb-dim", `of ${cpCount}`),
      ),
    );
    out.push(
      this.row(
        "Health",
        this.num(this.hp, (v) => (this.hp = v), { min: 0, max: 1000 }),
        this.btn("Set HP", () => c.act({ do: "health", car: sel, hp: Math.max(0, this.hp) })),
        this.btn("Wreck", () => c.act({ do: "health", car: sel, hp: 0 })),
      ),
    );
    out.push(
      this.row(
        "Damage",
        this.select<DamagePart | "all">(
          [...DAMAGE_PARTS.map((p) => ({ value: p as DamagePart | "all" })), { value: "all" as const }],
          this.dmgPart,
          (v) => (this.dmgPart = v),
        ),
        this.num(this.dmgPct, (v) => (this.dmgPct = v), { min: 0, max: 100, step: 5 }),
        el("span", "sb-dim", "%"),
        this.btn("Set damage", () =>
          c.act({ do: "damage", car: sel, part: this.dmgPart, value: Math.min(100, Math.max(0, this.dmgPct)) }),
        ),
        this.btn("Repair", () => c.act({ do: "damage", car: sel, part: "all", value: 0 })),
      ),
    );
    out.push(
      this.row(
        "Item",
        this.select<ItemId>(
          ITEM_IDS.map((id) => ({ value: id })),
          this.giveId,
          (v) => (this.giveId = v),
        ),
        this.btn("Give", () => c.act({ do: "item", car: sel, item: this.giveId })),
        this.btn("Use item", () => c.act({ do: "useItem", car: sel })),
        this.btn("Use secondary", () => c.act({ do: "useItem", car: sel, button: "secondary" })),
        this.btn("Use front", () => c.act({ do: "useItem", car: sel, button: "front" })),
        this.btn("Clear", () => c.act({ do: "item", car: sel, item: null })),
      ),
    );
    out.push(
      this.row(
        "Autopilot",
        this.num(this.autoSpeed, (v) => (this.autoSpeed = v), { min: 10, max: 400 }),
        el("span", "sb-dim", "km/h"),
        this.btn("On", () => c.act({ do: "autopilot", car: sel, on: true, speedKmh: this.autoSpeed })),
        this.btn("Off", () => c.act({ do: "autopilot", car: sel, on: false })),
      ),
    );
    out.push(
      this.row(
        "Hold input",
        this.select(
          Object.keys(HOLDS).map((k) => ({ value: k })),
          this.holdName,
          (k) => (this.holdName = k),
        ),
        this.num(this.holdSeconds, (v) => (this.holdSeconds = Math.max(0.1, v)), { min: 0.1 }),
        el("span", "sb-dim", "s"),
        this.btn("Hold", () =>
          c.act({ do: "input", car: sel, input: HOLDS[this.holdName] ?? {}, seconds: this.holdSeconds }),
        ),
      ),
    );
    return out;
  }

  // network ------------------------------------------------------------------

  private networkSection(c: SandboxController): Child[] {
    const net = c.netTarget;
    const out: Child[] = [];
    if (!net) return out;
    const live = net.viewerLink;
    const cur = { lagMs: live.lagMs, jitterMs: live.jitterMs, lossPercent: live.lossPercent };
    const commit = (): void =>
      c.act({
        do: "link",
        racer: 0,
        link: {
          lagMs: cur.lagMs,
          jitterMs: cur.jitterMs,
          stallProb: cur.lossPercent / 100,
          stallMs: Math.max(20, 2 * cur.lagMs),
        },
      });
    const slider = (label: string, key: keyof typeof cur, max: number, unit: string): HTMLElement => {
      const out2 = el("span", "sb-mono", `${cur[key]} ${unit}`);
      const i = h("input", {
        class: "sb-slider",
        type: "range",
        min: "0",
        max: String(max),
        step: "1",
        value: String(cur[key]),
      });
      i.addEventListener("input", () => {
        cur[key] = Number(i.value);
        out2.textContent = `${cur[key]} ${unit}`;
      });
      i.addEventListener("change", commit);
      return this.row(label, i, out2);
    };
    out.push(
      el("div", "sb-sub", "You (racer 0)"),
      slider("Lag", "lagMs", 400, "ms"),
      slider("Jitter", "jitterMs", 200, "ms"),
      slider("Loss", "lossPercent", 30, "%"),
    );
    out.push(
      this.row(
        "Actions",
        this.num(this.netSeconds, (v) => (this.netSeconds = Math.max(0.5, v)), { min: 0.5 }),
        el("span", "sb-dim", "s"),
        this.btn("Silence", () => c.act({ do: "silence", racer: 0, seconds: this.netSeconds })),
        this.btn("Stall", () => c.act({ do: "stall", racer: 0, seconds: this.netSeconds })),
      ),
    );
    c.def.racers.forEach((r, i) => {
      if (i === 0) return;
      const l = this.linkIn.get(i) ?? { lag: r.link?.lagMs ?? 0, jitter: r.link?.jitterMs ?? 0 };
      this.linkIn.set(i, l);
      const link = (): LinkSpec => ({ lagMs: l.lag, jitterMs: l.jitter });
      out.push(
        el("div", "sb-sub", `Bot ${i}: ${r.name}`),
        this.row(
          "Link",
          this.num(l.lag, (v) => (l.lag = Math.max(0, v)), { min: 0 }),
          el("span", "sb-dim", "+"),
          this.num(l.jitter, (v) => (l.jitter = Math.max(0, v)), { min: 0 }),
          el("span", "sb-dim", "ms"),
          this.btn("Set", () => c.act({ do: "link", racer: i, link: link() })),
        ),
        this.row(
          null,
          this.btn("Silence", () => c.act({ do: "silence", racer: i, seconds: this.netSeconds })),
          this.btn("Stall", () => c.act({ do: "stall", racer: i, seconds: this.netSeconds })),
          this.btn("Disconnect", () => c.act({ do: "disconnect", racer: i })),
        ),
      );
    });
    out.push(el("div", "sb-sub", "Live stats"));
    const stats = el("div", "sb-mono", "");
    stats.style.whiteSpace = "pre";
    this.dyn.push(() => {
      const p = c.probe;
      if (!p) return;
      const lines = p.net.map(
        (n, i) =>
          `${i} ${n.name.slice(0, 8).padEnd(8)} rtt ${n.rttMs.toFixed(0).padStart(3)}  ${n.snapshotsPerSec.toFixed(0).padStart(2)}/s  gaps ${n.snapshotGaps}  late ${n.lateInputs}  boom ${n.explosionsSeen}${n.connected ? "" : "  OFF"}${n.kicked ? "  KICKED" : ""}`,
      );
      const s = p.server;
      if (s)
        lines.push(
          `server: ${s.clients} clients  tick gaps ${s.tickGaps}  ${s.tickMsAvg.toFixed(1)}/${s.tickMsMax.toFixed(1)} ms  snap ${s.snapshotBytes} B`,
        );
      stats.textContent = lines.join("\n");
    });
    out.push(stats);
    return out;
  }

  // timeline -----------------------------------------------------------------

  private timelineSection(c: SandboxController): Child[] {
    const out: Child[] = [];
    out.push(
      el(
        "div",
        "sb-hint",
        c.recording
          ? "Recording: panel actions are added as steps."
          : "Not recording: panel actions run but are not saved (press Rec).",
      ),
    );
    const list = el("ul", "sb-list");
    const items: HTMLElement[] = [];
    c.def.steps.forEach((s, i) => {
      const x = this.btn("×", () => c.removeStep(i), "sb-btn--x");
      const li = h("li", { class: "sb-item" }, el("span", "sb-grow sb-mono", describeStep(s)), x);
      items.push(li);
      list.append(li);
    });
    if (items.length === 0) list.append(el("li", "sb-hint", "No steps yet."));
    this.dyn.push(() => {
      const applied = c.appliedSteps();
      c.def.steps.forEach((s, i) => items[i]?.classList.toggle("sb-item--done", applied.has(s)));
    });
    out.push(list);
    let label = "";
    out.push(
      this.row(
        null,
        this.text("", (v) => (label = v), "sb-in--wide"),
        this.btn("+ Mark", () => c.act({ do: "mark", label: label || "mark" })),
      ),
    );
    return out;
  }

  // checks -------------------------------------------------------------------

  private checksSection(c: SandboxController): Child[] {
    const out: Child[] = [];
    out.push(el("div", "sb-sub", "Live values (+check adds an assertion)"));
    const probeBox = el("div", "");
    let shownKeys = "";
    const sel = c.selected;
    const render = (): void => {
      const p = c.probe;
      if (!p) return;
      const leaves = this.probeLeaves(c, p, sel);
      const key = leaves.map((l) => l.path).join("|");
      if (key !== shownKeys) {
        shownKeys = key;
        probeBox.replaceChildren(
          ...leaves.map((l) => {
            const v = el("span", "sb-v", "");
            v.dataset["path"] = l.path;
            const add = this.btn("+check", () => this.addCheckFor(c, l.path), "sb-btn--mini");
            return el("div", "sb-kv", el("span", "sb-k", l.path), v, add);
          }),
        );
      }
      for (const l of leaves) {
        const node = probeBox.querySelector<HTMLElement>(`[data-path="${CSS.escape(l.path)}"]`);
        if (node) node.textContent = fmt(l.value);
      }
    };
    this.dyn.push(render);
    out.push(probeBox);
    out.push(el("div", "sb-sub", "Checks"));
    const list = el("div", "sb-list");
    const pills: { row: HTMLElement; res: HTMLElement }[] = [];
    c.def.checks.forEach((chk, i) => {
      const res = el("span", "sb-pending sb-mono", "");
      const row = el("div", "sb-checkrow");
      pills.push({ row, res });
      const atSel = h("select", { class: "sb-sel" });
      const atVal = typeof chk.at === "number" ? "t" : chk.at;
      for (const [v, l] of [
        ["end", "at end"],
        ["always", "always"],
        ["t", typeof chk.at === "number" ? `at ${chk.at}s` : "at now"],
      ] as const) {
        const o = h("option", { value: v }, l);
        if (v === atVal) o.selected = true;
        atSel.append(o);
      }
      atSel.addEventListener("change", () => {
        chk.at = atSel.value === "t" ? Math.max(0, Math.round(c.now() * 100) / 100) : (atSel.value as "end" | "always");
        c.emit();
      });
      const op = this.select(
        OPS.map((o) => ({ value: o })),
        chk.op,
        (o) => {
          chk.op = o;
          if (o === "between" && !Array.isArray(chk.value))
            chk.value = typeof chk.value === "number" ? [chk.value, chk.value] : [0, 0];
          if (o !== "between" && Array.isArray(chk.value)) chk.value = chk.value[0];
          c.emit();
        },
      );
      const val = this.text(
        Array.isArray(chk.value) ? chk.value.join(",") : String(chk.value),
        (t) => {
          chk.value = parseValue(t, chk.op);
          c.emit();
        },
        "sb-in--num",
      );
      val.style.width = "6em";
      const del = this.btn("×", () => c.removeCheck(i), "sb-btn--x");
      row.append(
        el("div", "sb-row", el("span", "sb-grow sb-mono", chk.name ?? chk.path), res, del),
        el("div", "sb-row", atSel, op, val),
      );
      list.append(row);
    });
    if (c.def.checks.length === 0) list.append(el("div", "sb-hint", "No checks yet."));
    this.dyn.push(() => {
      const r = c.runner.result();
      r.checks.forEach((cr, i) => {
        const p = pills[i];
        if (!p) return;
        const pending = cr.value === "pending";
        p.res.className = `${pending ? "sb-pending" : cr.ok ? "sb-pass" : "sb-fail"} sb-mono`;
        p.res.textContent = pending ? "…" : `${cr.ok ? "PASS" : "FAIL"} ${cr.value}`;
        p.row.className = `sb-checkrow${pending ? "" : cr.ok ? " sb-checkrow--pass" : " sb-checkrow--fail"}`;
      });
    });
    out.push(list);
    const final = el("div", "sb-msg", "");
    this.dyn.push(() => {
      const r = c.runner;
      final.hidden = !r.done;
      if (!r.done) return;
      const res = r.result();
      const bad = res.checks.filter((x) => !x.ok);
      final.className = `sb-msg ${res.ok ? "sb-msg--ok" : "sb-msg--err"}`;
      final.textContent =
        res.checks.length === 0
          ? "Run finished (no checks)."
          : res.ok
            ? `All ${res.checks.length} checks passed.`
            : `${bad.length} of ${res.checks.length} failed:\n${bad.map((b) => `- ${b.name}: ${b.value} (want ${b.expect})`).join("\n")}`;
    });
    out.push(final);
    return out;
  }

  private probeLeaves(c: SandboxController, p: ScenarioProbe, sel: number): Leaf[] {
    const leaves: Leaf[] = [];
    for (const k of ["phase", "raceTime", "countdown", "weapons", "tick", "totalLaps", "checkpointCount"] as const)
      leaves.push({ path: k, value: p[k] });
    const nR = p.racers.length;
    if (sel < nR) leaves.push(...leavesOf(p.racers[sel], `racers.${sel}.`, ["name"]));
    else if (p.dummies[sel - nR]) leaves.push(...leavesOf(p.dummies[sel - nR], `dummies.${sel - nR}.`, ["name"]));
    if (c.isOnline) {
      if (p.net[sel]) leaves.push(...leavesOf(p.net[sel], `net.${sel}.`, ["name"]));
      if (p.server) leaves.push(...leavesOf(p.server, "server."));
    }
    return leaves;
  }

  private addCheckFor(c: SandboxController, path: string): void {
    const p = c.probe;
    if (!p) return;
    let v: unknown = p;
    for (const seg of path.split(".")) v = (v as Record<string, unknown> | undefined)?.[seg];
    let check: ScenarioCheck;
    if (typeof v === "number") {
      const value = Math.round(v * 1000) / 1000;
      check = { at: "end", path, op: Number.isInteger(value) ? "==" : ">=", value };
    } else if (typeof v === "boolean" || typeof v === "string") check = { at: "end", path, op: "==", value: v };
    else return;
    c.addCheck(check);
  }

  // save / load --------------------------------------------------------------

  private saveSection(c: SandboxController): Child[] {
    const out: Child[] = [];
    const name = this.text(this.saveName, (v) => (this.saveName = v.trim()), "sb-in--wide");
    name.addEventListener("input", () => (this.saveName = name.value.trim()));
    const save = this.btn(
      "Save",
      () => {
        if (!isScenarioName(this.saveName)) {
          this.message = { text: "Name: lowercase letters, digits and dashes (max 64).", err: true };
          c.emit();
          return;
        }
        c.save(this.saveName).then(
          (m) => ((this.message = { text: m, err: false }), c.emit()),
          (e: unknown) => ((this.message = { text: e instanceof Error ? e.message : String(e), err: true }), c.emit()),
        );
      },
      "sb-btn--primary",
    );
    out.push(this.row("Name", name, save));
    out.push(
      this.row(
        "Description",
        this.text(c.def.description ?? "", (v) => (c.def.description = v.trim() || undefined), "sb-in--wide"),
      ),
    );
    if (this.message)
      out.push(el("div", `sb-msg${this.message.err ? " sb-msg--err" : " sb-msg--ok"}`, this.message.text));
    const lib = scenarioLibrary();
    for (const [file, def] of savedThisSession) {
      const i = lib.findIndex((e) => e.file === file);
      if (i >= 0) lib[i] = { file, def };
      else lib.push({ file, def });
    }
    const valid = lib.filter((e) => e.def);
    let pick = valid[0]?.file ?? "";
    out.push(
      this.row(
        "Load",
        this.select(
          valid.map((e) => ({ value: e.file, label: e.file.replace(/^scenarios\//, "").replace(/\.json$/, "") })),
          pick,
          (v) => (pick = v),
        ),
        this.btn("Load", () => {
          const e = valid.find((x) => x.file === pick);
          if (e?.def) void c.load(e.def);
        }),
      ),
    );
    if (lib.length > valid.length)
      out.push(
        el("div", "sb-hint sb-warn", `${lib.length - valid.length} saved file(s) are invalid (see the Sandbox menu).`),
      );
    if (c.log.length) out.push(el("div", "sb-sub", "Log"), el("div", "sb-msg sb-mono", c.log.slice(-6).join("\n")));
    return out;
  }

  // ------------------------------------------------------------------ live values

  private refresh(): void {
    if (this.root.hidden) return;
    for (const fn of this.dyn) fn();
  }
}

/** Parses a check value field: "a,b" for between; true/false; numbers; else a string. */
function parseValue(t: string, op: CheckOp): ScenarioCheck["value"] {
  const s = t.trim();
  if (op === "between") {
    const [a, b] = s.split(",").map((x) => Number(x));
    return [Number.isFinite(a) ? (a as number) : 0, Number.isFinite(b) ? (b as number) : 0];
  }
  if (s === "true") return true;
  if (s === "false") return false;
  const n = Number(s);
  if (s !== "" && Number.isFinite(n)) return n;
  return op === "==" || op === "!=" ? s : 0;
}
