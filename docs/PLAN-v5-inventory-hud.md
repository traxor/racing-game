# Plan v5: inventory HUD (button prompts, input-device detection, item artwork)

Status: **done** (WP1-4; verified on WebGL and WebGPU). Scope: the item panel at the top left of the in-race HUD (`src/ui/hud/Hud.ts`), plus a small
input-device tracker in `src/input/`. Nothing here touches the sim, the protocol or `npm run sim` results.

## Where we are

- `Hud.ts` builds the panel out of Babylon GUI primitives: a 168 px ROOF slot and two 128x76 px FRONT / REAR slots.
- Only the Seeker has art (a missile built from 7 rectangles and ellipses, `Hud.ts:415-452`). Other roof items show a
  text mark (`III`, `<<`, `::`, `*`, `////`). The FRONT / REAR slots show the item name as text and nothing else.
- The HUD never says which button fires an item. The bindings are written out in three places that have to be kept in
  step by hand: `input/Input.ts`, `ui/menu/controlsData.ts` and the stuck hint string "Press R / Y" (`Hud.ts:662`).
- `Input` merges keyboard and every gamepad into one `InputState` and doesn't track which device was used last.
  Offline the session owns an `Input` (`RaceSession.ts:456`), online the App does (`App.ts:786`).
- Each item's button comes from `TUNING.weapons.items.*.button`: `primary` (all roof items), `secondary` (flares, oil,
  spikes, barrier, mine) or `none` (ram plate and rear guard, which are passive shields).

## Goals

1. Each slot shows the button that uses its item, for the device in use: a keycap (`E`, `Q`) for keyboard and mouse,
   a face-button glyph (`X`, `B`) for a controller. Passive items show no button.
2. The prompt switches to whichever device was used last, without flickering from stick drift or a resting finger.
3. All 12 items get detailed, realistic-looking icons in the ROOF slot and in the FRONT / REAR slots.
4. Bindings live in one table that the input code, the Controls screen and the HUD all read.

## WP1: one binding table

New file `src/input/bindings.ts` (pure, DOM-free):

```ts
export type Action = "throttle" | "brake" | "steerLeft" | "steerRight" | "drift" | "primary" | "secondary" | "lookBack" | "reset";
export const KEY_BINDINGS: Record<Action, readonly string[]>;   // KeyboardEvent.code values, first = shown in prompts
export const PAD_BINDINGS: Record<Action, readonly PadInput[]>; // { button: n } | { axis, dir } | { trigger: n }
export function keyLabel(code: string): string;                 // "KeyE" -> "E", "ControlLeft" -> "CTRL", "Space" -> "SPACE"
```

- `Input.poll()` reads these tables instead of its literals. The behaviour stays the same; this only moves the data.
- `controlsData.ts` builds its `keyboard` / `gamepad` strings from the tables.
- `unit:` check: every action has at least one key and one pad input, and `keyLabel` gives the expected label for
  every code in use.

## WP2: input-device tracker

New file `src/input/InputDevice.ts`, with a pure core so it can be unit-tested:

```ts
export type InputDevice = "kbm" | "pad";
export type PadStyle = "xbox" | "playstation" | "generic";
export class InputDeviceTracker {
  get device(): InputDevice;
  get padStyle(): PadStyle;
  noteKey(): void;            // keydown or mousedown
  notePad(pad: Gamepad): void; // called from poll() for each connected pad
}
export function padStyleFromId(id: string): PadStyle; // pure: "054c" / "DualSense" / "Wireless Controller" -> playstation
```

- **Switch to `pad`** only on a real action: a button press (`value > 0.5`), a trigger past 0.3, or a stick past 0.5.
  The steering deadzone is too small for this: a drifting stick would keep stealing the prompt from the keyboard.
- **Switch to `kbm`** on `keydown` or `mousedown`. Mouse moves don't count, since a nudged mouse during a pad race
  shouldn't flip the prompts.
- **Start state:** `kbm`, or `pad` if a gamepad is already connected and has a button held. Plugging a pad in
  (`gamepadconnected`) changes nothing until it is used.
- **Ownership:** implemented as a module singleton, `sharedInputDevice()`, instead of an App-owned tracker: input
  devices are physical and global, so offline and online `Input` instances feed the same one via `poll()` and it lasts
  across races. The singleton attaches `keydown` / `mousedown` listeners lazily; `force()` is the debug override.
- **To the HUD:** `HudState` gets `inputDevice` and `padStyle`. The HUD only re-renders a prompt when either changes.
- **Debug and testing:** `?pad=xbox|playstation|generic` forces a device in the browser. `__game.setInputDevice(d, style?)`
  does the same at runtime, which lets us screenshot pad prompts without a controller plugged in.
- `unit:` check: drive the pure core with a scripted sequence (stick noise of 0.2 stays `kbm`, then a button press
  switches to `pad`, then a keydown switches back) and check `padStyleFromId` against sample ids.

## WP3: button prompts in the slots

New file `src/ui/hud/ButtonPrompt.ts`: a small GUI control that draws one of these:

- **Keycap** (`kbm`): a rounded, slightly bevelled key with a top highlight and the label (`E`, `Q`, `CTRL`), wide
  enough for the text.
- **Pad face button** (`pad`): a filled circle with a rim. Xbox style uses letters on the usual colours (A green,
  B red, X blue, Y yellow). PlayStation style uses the shape glyphs (cross, circle, square, triangle) on dark grey.
  Generic uses a plain grey circle labelled by position. Bumpers (LB / RB / L1 / R1) are drawn as a pill. All of
  these are standard button names and shapes: no platform logos.
- **Hold modifier:** a small "HOLD" tag before the glyph, for the Gatling.
- **Disabled:** drawn at 35% alpha while the item can't fire right now (Gatling overheated, car wrecked, countdown,
  finished).

The prompt for each slot comes from a pure function in `ui/hud/itemPrompt.ts`:
`promptFor(mount: Mount, item: MountedItem | null, device, padStyle) -> { glyph, label, hold, dim } | null`
(empty slots return their mount's default button with `dim: true`), plus `aimBackPrompt(item, device, padStyle)` for
the ROOF strip. It reads `itemMeta(id).button`
together with the WP1 tables:

| Item button | KBM | Xbox | PlayStation |
|---|---|---|---|
| `primary` (roof) | `E` | `X` | square |
| `primary` + hold (Gatling) | HOLD `E` | HOLD `X` | HOLD square |
| `secondary` (rear) | `Q` | `B` | circle |
| `none` (ram plate, rear guard) | no prompt, small "PASSIVE" tag | same | same |

It shows the first binding only. "E / F / Ctrl" stays on the Controls screen; the HUD keeps to one glyph.

Where the prompts go (decided: **every slot carries its hint, always**):
- **ROOF:** a 34 px fire glyph on the bottom-left corner of the slot, straddling the border. The heat bar moves right
  to make room.
- **ROOF aim-back hint (required):** a second, smaller 24 px glyph strip under the ROOF slot: `[C] AIM BACK`
  (`[RB]` / `[R1]` on a pad). It shows whenever a roof weapon is mounted. While Look back is held it lights up in the
  item's colour, so the player sees the roof weapon is now aimed backward. The Tail-gunner already fires backward, so
  its strip reads `[C] LOOK BACK` (camera only) instead.
- **FRONT / REAR:** a 24 px glyph at the left of the slot: `[Q]` / `[B]` / circle on the rear slot. The front slot has
  no fire button (its only item is the passive ram plate), so it shows the PASSIVE tag in the same place.
- **Empty slots keep their hint**, drawn at 35% alpha: an empty roof still shows `[E]` and the aim-back strip, an
  empty rear shows `[Q]`. Players learn the buttons before their first pickup, and the panel doesn't jump around when
  an item arrives.

The stuck hint "Press R / Y" switches to the device-aware prompt too (`Press [R]` or `Press [Y]`).

`unit:` check: `promptFor` gives the right prompt for all 12 items × 2 devices × 3 pad styles, including
`button: "none"` → PASSIVE and empty mounts → their default button, dimmed. `aimBackPrompt` gives LOOK BACK for the
Tail-gunner and AIM BACK for the other roof weapons.

## WP4: item artwork

### How it's built

Each icon is a hand-authored **inline SVG string** in `src/ui/hud/icons/` (one file per item, plus `index.ts`
exporting `ITEM_ICONS: Record<ItemId, string>`).

- No network fetch and no entry in `assets/mapAssets.ts`. The HUD can't show a missing-icon frame, and the icons are
  plain source text: easy to diff and open in a browser.
- SVG allows gradients, highlights, soft shadows and fine linework. The GUI primitives we use now don't.
- `src/ui/hud/iconCache.ts` decodes each SVG once into an `HTMLImageElement` (a data URL with `decode()`). It does this
  at HUD construction, which is part of the loading phase before `raceReady`. Each slot keeps a single GUI `Image` and
  swaps its `domImage` when the item changes. That means no per-swap decoding and no 36 hidden controls.
  Chrome rasterizes a vector image at the draw size, so the icons stay sharp at any canvas resolution.
- The HUD is view-only and never runs in the headless sim, so this stays out of `npm run sim`.

### Style rules (shared by all 12)

- 3/4 side view lit from the top left. Each icon has a dark outline (2 px at 128 px), a cast shadow underneath, a
  specular highlight strip on metal, and a subtle rim light in the item's `ITEM_STYLE.color`. The rim light keeps the
  existing colour coding.
- Muted, realistic materials (gunmetal, brushed steel, olive and grey military paint, hazard yellow, worn rubber).
  Saturated colour only for warnings, flames and lights.
- Authored on a 128×128 viewBox. The art has to read at 48 px (FRONT / REAR) as well as at 120 px (ROOF), so: strong
  silhouette first, detail second, no hairlines under 1.5 px.
- Original designs only. No real-world weapon models, markings or brand logos (CLAUDE.md, "Original IP only").

### Per item

| Item | Icon |
|---|---|
| **Seeker** (missile) | Redraw the current concept with more detail: a white-grey body with panel lines, a glossy seeker nose with a sensor glint, a red band, four swept fins seen in perspective, an exhaust nozzle with a hot-blue core and an orange plume. |
| **Darts** | Three slim unguided rockets side by side, staggered, in olive paint with yellow tips and small tail fins, coming out of a short 3-tube launch pod. |
| **Tail-gunner** | A missile pointing backward (to the left) with a curved rear-facing arrow trail and a small car-tail silhouette, so "fires backward" reads at a glance. Cyan seeker head. |
| **Hornet** | A boxy 6-cell launcher seen from the front at an angle. Two cells show micro-missile noses with yellow and black hazard tips, and one cell is firing with a small flash. |
| **Gatling** | A six-barrel rotary cannon on a short turret mount: a barrel cluster with a front clamp ring, a gunmetal receiver, an ammo feed chute and an orange heat glow at the muzzles. Heat bar and round count stay as now. |
| **Flares** | A rear dispenser block with two hot magnesium flares arcing up and away, each with a white-yellow core, a soft glow and a smoke trail. |
| **Ram plate** | An angled armoured wedge plate seen from the front quarter: bolted steel with a brushed highlight, battle scuffs and a reinforced lower edge. |
| **Rear guard** | A curved armour shell with a faint hex energy pattern along its edge, showing the 120 degree sector as a translucent arc behind it. |
| **Oil** | A dented steel drum on its side with a glossy black slick spreading from it, rainbow sheen on the puddle. |
| **Spikes** | A folding strip of caltrop spikes: dark steel tetrahedral spikes on a hinged strip with yellow and black end caps, viewed low so the points read. |
| **Barrier** | A concrete jersey barrier with red and white reflective chevron panels, chipped edges and a darker base, in perspective so its weight reads. |
| **Mine** | A low disc mine with a ribbed casing, a pressure plate in the middle, a blinking red arming LED (the glow can pulse via alpha in `Hud.update`) and a hazard stripe around the rim. |

### Slot layout changes

- **ROOF:** a 120 px icon centred. The name label stays at the top. Charges become a badge at the bottom right
  (`x3`), or pips for Darts. The Gatling keeps its heat bar and shows its round count in the badge.
- **FRONT / REAR:** grow to 150×76. A 52 px icon on the left (after the prompt glyph), the name and charges stacked
  on the right, and the shield HP bar and seconds as now. The mini slots move 22 px to the right so the panel keeps
  its spacing.
- Empty slots show a faint outline of the mount (a roof rail, front bumper or rear hitch) instead of "-".
- The pickup "pop" stays. New: a short white flash over the icon on pickup, using the same timer.

## Order and splitting

1. WP1 (bindings): small and mechanical. Needed by WP2 and WP3.
2. WP2 (tracker) and WP4 (artwork) can then run **in parallel**: they touch different files. WP4 adds files under
   `ui/hud/icons/` plus `iconCache.ts`, and changes only the slot-building part of `Hud.ts`.
3. WP3 (prompts) last, since it needs WP1 + WP2 and lands in the same `Hud.ts` block as WP4.

Per the delegation habit: cheaper subagents write the SVGs and the mechanical WP1 refactor. The main session reviews
each icon at 48 px and at 120 px and does the browser checks.

## Verification

- `npm run typecheck`, `npm run lint`, and `npm run sim -- unit` for the new pure checks. Then a full `npm run sim`,
  which should show no changes because the HUD is view-only.
- Browser, on WebGPU and on `?engine=webgl`, starting from `?map=pinewood-ridge`:
  - `__game.giveItem(id)` for each of the 12 items, with a screenshot of the panel at 1080p and at a 720p window. An
    icon contact sheet at 48 px and 120 px gets reviewed side by side.
  - `__game.setInputDevice("pad", "xbox" | "playstation")` and back to `"kbm"`: check the prompts swap, the Gatling
    shows HOLD, and the shields show PASSIVE. Empty slots show dimmed hints, and the aim-back strip lights up while
    `C` is held.
  - Real input: press a key, then touch a gamepad if one is available. Check stick noise doesn't flip the prompt.
  - Read the console for GUI or image decode errors. Check `passTimes()` / the frame time didn't move (the GUI texture
    only redraws on change).
- Online: one `npm run server` race with a client, to check prompts work with the App-owned `Input`.

## Out of scope

- Rebinding keys (the binding table in WP1 makes it possible later).
- 3D rendered icons (render-to-texture of the in-game mount meshes). They would match the world exactly but cost a
  render pass per item at load. SVG art is the cheaper, sharper choice for now.
- Touch controls.
