// Avatars: 30 round portraits drawn by the owner (public/assets/avatars/pNN.webp, 192 px): 20 drivers, 6 animals and
// 4 masked ones. DOM-free data: ids, kinds, short names, the fixed avatar of each bot name and a stable hash for any
// other name. The menu and the HUD show them as <img> (avatarImg). Ids only travel through settings and the wire.
import { DRIVER_NAMES } from "./drivers";

export type AvatarKind = "driver" | "animal" | "masked";
export type AvatarGender = "woman" | "man";

export interface AvatarEntry {
  id: string;
  kind: AvatarKind;
  /** Drivers only. */
  gender?: AvatarGender;
  /** Short accessible name. */
  label: string;
}

const man = (id: string, label: string): AvatarEntry => ({ id, kind: "driver", gender: "man", label });
const woman = (id: string, label: string): AvatarEntry => ({ id, kind: "driver", gender: "woman", label });
const animal = (id: string, label: string): AvatarEntry => ({ id, kind: "animal", label });
const masked = (id: string, label: string): AvatarEntry => ({ id, kind: "masked", label });

export const AVATAR_DRIVERS: readonly AvatarEntry[] = [
  man("p01", "Brown swept hair"),
  woman("p02", "Black ponytail, pink streaks"),
  man("p03", "Short curls, yellow shades"),
  woman("p04", "White hair, goggles on head"),
  man("p05", "Beard, red cap, headphones"),
  woman("p06", "Chequered cap, peace sign"),
  woman("p10", "Purple hair, blue visor"),
  man("p11", "White hair, face paint"),
  woman("p12", "Pink hair buns"),
  woman("p14", "Blue hair, goggles"),
  man("p15", "Red shades"),
  woman("p16", "Blonde, cap, peace sign"),
  man("p17", "Locs, purple shades"),
  woman("p18", "Red hair, green headset"),
  man("p19", "Grey beard, glasses"),
  man("p22", "Hood and orange cap"),
  woman("p23", "Braids, yellow shades"),
  woman("p25", "Black bob, red face paint"),
  man("p26", "Blue visor, headset"),
  woman("p29", "Beanie, blue hair"),
];

export const AVATAR_ANIMALS: readonly AvatarEntry[] = [
  animal("p08", "Fox"),
  animal("p09", "Panda with shades"),
  animal("p20", "Cat with goggles"),
  animal("p21", "Green alien"),
  animal("p27", "Corgi"),
  animal("p28", "Hamster"),
];

export const AVATAR_MASKED: readonly AvatarEntry[] = [
  masked("p07", "Robot helmet"),
  masked("p13", "Hooded gas mask"),
  masked("p24", "Pink racing helmet"),
  masked("p30", "Hooded figure"),
];

/** The picker's groups, in order. */
export const AVATAR_GROUPS: readonly { kind: AvatarKind; title: string; entries: readonly AvatarEntry[] }[] = [
  { kind: "driver", title: "Drivers", entries: AVATAR_DRIVERS },
  { kind: "animal", title: "Animals", entries: AVATAR_ANIMALS },
  { kind: "masked", title: "Masked", entries: AVATAR_MASKED },
];

const ALL: readonly AvatarEntry[] = AVATAR_GROUPS.flatMap((g) => g.entries);
export const AVATAR_IDS: readonly string[] = ALL.map((a) => a.id);
export const DEFAULT_AVATAR = "p01";

const BY_ID = new Map(ALL.map((a) => [a.id, a]));

export function isAvatarId(x: unknown): x is string {
  return typeof x === "string" && BY_ID.has(x);
}

/** A random DRIVER avatar; `rnd` returns [0, 1) (the caller's: Math.random in the app layer, never in the sim). */
export function randomAvatar(rnd: () => number): string {
  const i = Math.min(AVATAR_DRIVERS.length - 1, Math.floor(rnd() * AVATAR_DRIVERS.length));
  return AVATAR_DRIVERS[i]!.id;
}

/**
 * A saved / received avatar id, or when it is not one (unset, garbage, old drawn ids a01.. / b01.. / c01..) a random
 * driver from `rnd` if given, else the default.
 */
export function sanitizeAvatar(x: unknown, rnd?: () => number): string {
  if (isAvatarId(x)) return x;
  return rnd ? randomAvatar(rnd) : DEFAULT_AVATAR;
}

export function avatarKind(id: string): AvatarKind {
  return BY_ID.get(id)?.kind ?? "driver";
}

/** A short accessible name: "Brown swept hair (man)", "Fox". */
export function avatarLabel(id: string): string {
  const a = BY_ID.get(id) ?? BY_ID.get(DEFAULT_AVATAR)!;
  return a.gender ? `${a.label} (${a.gender})` : a.label;
}

/** The fixed avatar of each bot name in `DRIVER_NAMES`. */
export const DRIVER_AVATARS: Readonly<Record<string, string>> = {
  "Kasper Voss": "p01",
  "Mara Okonkwo": "p23",
  "Dex Harlan": "p05",
  "Juno Ferreira": "p06",
  "Rio Castellan": "p15",
  "Tess Nakamura": "p02",
  "Odin Brandt": "p11",
  "Sable Quinn": "p18",
};

/** The avatar of a name: a bot's fixed one, else a stable hash (FNV-1a) over the drivers only. */
export function avatarForName(name: string): string {
  if (Object.hasOwn(DRIVER_AVATARS, name)) return DRIVER_AVATARS[name]!;
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193) >>> 0;
  return AVATAR_DRIVERS[hash % AVATAR_DRIVERS.length]!.id;
}

/** Names that have a fixed avatar (kept in step with DRIVER_NAMES by a unit check). */
export const MAPPED_NAMES: readonly string[] = DRIVER_NAMES;

/** Where an avatar's picture is served from. */
export function avatarUrl(id: string): string {
  return `/assets/avatars/${sanitizeAvatar(id)}.webp`;
}

/** The avatar as an <img> string at `sizePx` (CSS px; the file is 192 px). The frame round it is the caller's. */
export function avatarImg(id: string, sizePx = 64): string {
  const size = Math.max(8, Math.min(512, Math.round(sizePx)));
  return `<img src="${avatarUrl(id)}" alt="" width="${size}" height="${size}" decoding="async" draggable="false">`;
}
