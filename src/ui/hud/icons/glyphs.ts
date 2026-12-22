// The 17 item icons as flat vector glyphs on a 128 box, coloured by what the item does (attack orange, protect blue, trap
// yellow, speed purple). Each part has a role: m = main colour, s = its shade, a = white accent, k = dark cut-out; `@` in the
// fragment stands for the role's colour. Pure strings, no DOM.
import type { ItemId } from "../../../types";

export type ItemKind = "attack" | "protect" | "trap" | "speed";

export const ITEM_KIND: Record<ItemId, ItemKind> = {
  missile: "attack",
  tailgunner: "attack",
  darts: "attack",
  hornet: "attack",
  skyhammer: "attack",
  gatling: "attack",
  chainshot: "attack",
  grapple: "attack",
  ramplate: "protect",
  rearguard: "protect",
  smoke: "protect",
  flares: "protect",
  oil: "trap",
  spikes: "trap",
  barrier: "trap",
  mine: "trap",
  boost: "speed",
};

/** Main colour and shade of each kind. */
export const KIND_COLORS: Record<ItemKind, { readonly main: string; readonly shade: string }> = {
  attack: { main: "#ff7a45", shade: "#cf4517" },
  protect: { main: "#5cc8ff", shade: "#2583c4" },
  trap: { main: "#ffd23a", shade: "#cf9310" },
  speed: { main: "#c9a2ff", shade: "#8a5bdc" },
};

type Role = "m" | "s" | "a" | "k";
type Part = readonly [role: Role, svg: string];

const GLYPHS: Record<ItemId, readonly Part[]> = {
  missile: [
    ["m", '<g transform="translate(62 66) rotate(-42) scale(1.04)"><path d="M-32 -13H20V0H-32Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(62 66) rotate(-42) scale(1.04)"><path d="M-32 0H20V13H-32Z" fill="@"></path></g>'],
    [
      "a",
      '<g transform="translate(62 66) rotate(-42) scale(1.04)"><path d="M25 -13C42 -11 54 -5 60 0C54 5 42 11 25 13Z" fill="@"></path></g>',
    ],
    [
      "m",
      '<g transform="translate(62 66) rotate(-42) scale(1.04)"><path d="M-30 -17L-46 -34H-26L-8 -17Z" fill="@"></path></g>',
    ],
    [
      "s",
      '<g transform="translate(62 66) rotate(-42) scale(1.04)"><path d="M-30 17L-46 34H-26L-8 17Z" fill="@"></path></g>',
    ],
    [
      "k",
      '<g transform="translate(62 66) rotate(-42) scale(1.04)"><rect x="2" y="-13" width="6" height="26" rx="0" fill="@"></rect></g>',
    ],
    [
      "a",
      '<g transform="translate(62 66) rotate(-42) scale(1.04)"><path d="M-37 -9L-62 0L-37 9Z" fill="@"></path></g>',
    ],
  ],
  tailgunner: [
    ["m", '<g transform="translate(66 44) rotate(180) scale(.95)"><path d="M-32 -13H20V0H-32Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(66 44) rotate(180) scale(.95)"><path d="M-32 0H20V13H-32Z" fill="@"></path></g>'],
    [
      "a",
      '<g transform="translate(66 44) rotate(180) scale(.95)"><path d="M25 -13C42 -11 54 -5 60 0C54 5 42 11 25 13Z" fill="@"></path></g>',
    ],
    [
      "m",
      '<g transform="translate(66 44) rotate(180) scale(.95)"><path d="M-30 -17L-46 -34H-26L-8 -17Z" fill="@"></path></g>',
    ],
    [
      "s",
      '<g transform="translate(66 44) rotate(180) scale(.95)"><path d="M-30 17L-46 34H-26L-8 17Z" fill="@"></path></g>',
    ],
    [
      "k",
      '<g transform="translate(66 44) rotate(180) scale(.95)"><rect x="2" y="-13" width="6" height="26" rx="0" fill="@"></rect></g>',
    ],
    [
      "a",
      '<path d="M34 104H92C112 104 118 86 116 66" fill="none" stroke="@" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"></path>',
    ],
    ["a", '<path d="M40 88L16 104L40 120Z" fill="@"></path>'],
  ],
  darts: [
    ["m", '<g transform="translate(54 26) scale(.74)"><path d="M-46 -9H20V0H-46Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(54 26) scale(.74)"><path d="M-46 0H20V9H-46Z" fill="@"></path></g>'],
    ["a", '<g transform="translate(54 26) scale(.74)"><path d="M25 -9L58 0L25 9Z" fill="@"></path></g>'],
    ["m", '<g transform="translate(54 26) scale(.74)"><path d="M-44 -12L-60 -24H-40L-24 -12Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(54 26) scale(.74)"><path d="M-44 12L-60 24H-40L-24 12Z" fill="@"></path></g>'],
    ["m", '<g transform="translate(76 64) scale(.74)"><path d="M-46 -9H20V0H-46Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(76 64) scale(.74)"><path d="M-46 0H20V9H-46Z" fill="@"></path></g>'],
    ["a", '<g transform="translate(76 64) scale(.74)"><path d="M25 -9L58 0L25 9Z" fill="@"></path></g>'],
    ["m", '<g transform="translate(76 64) scale(.74)"><path d="M-44 -12L-60 -24H-40L-24 -12Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(76 64) scale(.74)"><path d="M-44 12L-60 24H-40L-24 12Z" fill="@"></path></g>'],
    ["m", '<g transform="translate(54 102) scale(.74)"><path d="M-46 -9H20V0H-46Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(54 102) scale(.74)"><path d="M-46 0H20V9H-46Z" fill="@"></path></g>'],
    ["a", '<g transform="translate(54 102) scale(.74)"><path d="M25 -9L58 0L25 9Z" fill="@"></path></g>'],
    ["m", '<g transform="translate(54 102) scale(.74)"><path d="M-44 -12L-60 -24H-40L-24 -12Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(54 102) scale(.74)"><path d="M-44 12L-60 24H-40L-24 12Z" fill="@"></path></g>'],
  ],
  hornet: [
    ["m", '<rect x="10" y="24" width="108" height="38" rx="7" fill="@"></rect>'],
    ["s", '<rect x="10" y="66" width="108" height="38" rx="7" fill="@"></rect>'],
    ["k", '<circle cx="32" cy="44" r="14" fill="@"></circle>'],
    ["a", '<circle cx="32" cy="44" r="8" fill="@"></circle>'],
    ["k", '<circle cx="32" cy="84" r="14" fill="@"></circle>'],
    ["a", '<circle cx="32" cy="84" r="8" fill="@"></circle>'],
    ["k", '<circle cx="64" cy="44" r="14" fill="@"></circle>'],
    ["a", '<circle cx="64" cy="44" r="8" fill="@"></circle>'],
    ["k", '<circle cx="64" cy="84" r="14" fill="@"></circle>'],
    ["a", '<circle cx="64" cy="84" r="8" fill="@"></circle>'],
    ["k", '<circle cx="96" cy="44" r="14" fill="@"></circle>'],
    ["a", '<circle cx="96" cy="44" r="8" fill="@"></circle>'],
    ["k", '<circle cx="96" cy="84" r="14" fill="@"></circle>'],
    ["a", '<circle cx="96" cy="84" r="8" fill="@"></circle>'],
  ],
  skyhammer: [
    ["a", '<ellipse cx="64" cy="106" rx="54" ry="15" fill="@"></ellipse>'],
    ["k", '<ellipse cx="64" cy="106" rx="42" ry="9" fill="@"></ellipse>'],
    ["m", '<g transform="translate(64 50) rotate(90) scale(.92)"><path d="M-32 -13H20V0H-32Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(64 50) rotate(90) scale(.92)"><path d="M-32 0H20V13H-32Z" fill="@"></path></g>'],
    [
      "a",
      '<g transform="translate(64 50) rotate(90) scale(.92)"><path d="M25 -13C42 -11 54 -5 60 0C54 5 42 11 25 13Z" fill="@"></path></g>',
    ],
    [
      "m",
      '<g transform="translate(64 50) rotate(90) scale(.92)"><path d="M-30 -17L-46 -32H-26L-8 -17Z" fill="@"></path></g>',
    ],
    [
      "s",
      '<g transform="translate(64 50) rotate(90) scale(.92)"><path d="M-30 17L-46 32H-26L-8 17Z" fill="@"></path></g>',
    ],
    [
      "k",
      '<g transform="translate(64 50) rotate(90) scale(.92)"><rect x="2" y="-13" width="6" height="26" rx="0" fill="@"></rect></g>',
    ],
    [
      "a",
      '<path d="M12 26L23 38L34 26M12 46L23 58L34 46M94 26L105 38L116 26M94 46L105 58L116 46" fill="none" stroke="@" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"></path>',
    ],
  ],
  gatling: [
    ["m", '<rect x="12" y="32" width="40" height="26" rx="5" fill="@"></rect>'],
    ["s", '<rect x="12" y="58" width="40" height="20" rx="4" fill="@"></rect>'],
    ["s", '<path d="M22 84H44L54 108H12Z" fill="@"></path>'],
    ["m", '<rect x="57" y="33" width="44" height="8" rx="2" fill="@"></rect>'],
    ["m", '<rect x="57" y="45" width="44" height="8" rx="2" fill="@"></rect>'],
    ["s", '<rect x="57" y="57" width="44" height="8" rx="2" fill="@"></rect>'],
    ["s", '<rect x="57" y="69" width="44" height="8" rx="2" fill="@"></rect>'],
    ["m", '<rect x="74" y="28" width="9" height="54" rx="3" fill="@"></rect>'],
    ["a", '<path d="M106 36L124 40L114 50L126 56L114 62L124 72L106 76Z" fill="@"></path>'],
  ],
  chainshot: [
    ["m", '<g transform="rotate(-42 64 64)"><circle cx="16" cy="64" r="23" fill="@"></circle></g>'],
    ["s", '<g transform="rotate(-42 64 64)"><path d="M-7 64A23 23 0 0 0 39 64Z" fill="@"></path></g>'],
    ["m", '<g transform="rotate(-42 64 64)"><circle cx="112" cy="64" r="23" fill="@"></circle></g>'],
    ["s", '<g transform="rotate(-42 64 64)"><path d="M89 64A23 23 0 0 0 135 64Z" fill="@"></path></g>'],
    [
      "a",
      '<g transform="rotate(-42 64 64)"><rect x="38" y="57" width="24" height="14" rx="7" fill="none" stroke="@" stroke-width="6"></rect></g>',
    ],
    [
      "a",
      '<g transform="rotate(-42 64 64)"><rect x="66" y="57" width="24" height="14" rx="7" fill="none" stroke="@" stroke-width="6"></rect></g>',
    ],
    ["a", '<g transform="rotate(-42 64 64)"><rect x="57" y="60.5" width="14" height="7" rx="3" fill="@"></rect></g>'],
  ],
  grapple: [
    [
      "a",
      '<g transform="translate(66 62) rotate(45)"><path d="M0 -64L24 -20L6 -28V-14H-6V-28L-24 -20Z" fill="@"></path></g>',
    ],
    ["m", '<g transform="translate(66 62) rotate(45)"><path d="M-6 -8H0V34H-6Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(66 62) rotate(45)"><path d="M0 -8H6V34H0Z" fill="@"></path></g>'],
    ["m", '<g transform="translate(66 62) rotate(45)"><path d="M-10 4L-24 22L-20 28L-10 20Z" fill="@"></path></g>'],
    ["s", '<g transform="translate(66 62) rotate(45)"><path d="M10 4L24 22L20 28L10 20Z" fill="@"></path></g>'],
    [
      "m",
      '<g transform="translate(66 62) rotate(45)"><circle cx="0" cy="44" r="8" fill="none" stroke="@" stroke-width="6"></circle></g>',
    ],
    [
      "s",
      '<path d="M28 101C10 118 8 84 26 74C40 66 44 50 28 40C20 35 14 30 16 18" fill="none" stroke="@" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"></path>',
    ],
  ],
  ramplate: [
    ["m", '<path d="M12 34L61 18V94L12 80Z" fill="@"></path>'],
    ["s", '<path d="M67 18L116 34V80L67 94Z" fill="@"></path>'],
    ["a", '<path d="M12 87L61 101V114L12 100Z" fill="@"></path>'],
    ["a", '<path d="M116 87L67 101V114L116 100Z" fill="@"></path>'],
    ["k", '<circle cx="25" cy="44" r="4.5" fill="@"></circle>'],
    ["k", '<circle cx="48" cy="36" r="4.5" fill="@"></circle>'],
    ["k", '<circle cx="25" cy="70" r="4.5" fill="@"></circle>'],
    ["k", '<circle cx="48" cy="77" r="4.5" fill="@"></circle>'],
    ["k", '<circle cx="103" cy="44" r="4.5" fill="@"></circle>'],
    ["k", '<circle cx="80" cy="36" r="4.5" fill="@"></circle>'],
    ["k", '<circle cx="103" cy="70" r="4.5" fill="@"></circle>'],
    ["k", '<circle cx="80" cy="77" r="4.5" fill="@"></circle>'],
  ],
  rearguard: [
    ["m", '<path d="M61 10V118C36 106 18 88 18 60V26C34 26 50 20 61 10Z" fill="@"></path>'],
    ["s", '<path d="M67 10V118C92 106 110 88 110 60V26C94 26 78 20 67 10Z" fill="@"></path>'],
    [
      "k",
      '<path d="M42 50L64 70L86 50" fill="none" stroke="@" stroke-width="17" stroke-linecap="round" stroke-linejoin="round"></path>',
    ],
    [
      "a",
      '<path d="M42 50L64 70L86 50" fill="none" stroke="@" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"></path>',
    ],
  ],
  smoke: [
    ["s", '<circle cx="98" cy="52" r="22" fill="@"></circle>'],
    ["s", '<circle cx="84" cy="72" r="20" fill="@"></circle>'],
    ["m", '<circle cx="52" cy="46" r="24" fill="@"></circle>'],
    ["m", '<circle cx="78" cy="36" r="26" fill="@"></circle>'],
    ["m", '<circle cx="64" cy="62" r="20" fill="@"></circle>'],
    ["k", '<rect x="22" y="68" width="42" height="56" rx="6" fill="@"></rect>'],
    ["s", '<rect x="37" y="72" width="12" height="8" rx="2" fill="@"></rect>'],
    ["m", '<rect x="27" y="82" width="32" height="38" rx="6" fill="@"></rect>'],
    ["a", '<rect x="27" y="94" width="32" height="11" rx="0" fill="@"></rect>'],
  ],
  flares: [
    ["m", '<rect x="40" y="8" width="48" height="16" rx="4" fill="@"></rect>'],
    [
      "s",
      '<path d="M50 32C48 52 38 62 27 72M78 32C80 52 90 62 101 72" fill="none" stroke="@" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"></path>',
    ],
    [
      "m",
      '<path d="M64 32V74" fill="none" stroke="@" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"></path>',
    ],
    [
      "a",
      '<path d="M25 62L31.240000000000002 79.76L49 86L31.240000000000002 92.24L25 110L18.759999999999998 92.24L1 86L18.759999999999998 79.76Z" fill="@"></path>',
    ],
    ["a", '<path d="M64 68L71.28 88.72L92 96L71.28 103.28L64 124L56.72 103.28L36 96L56.72 88.72Z" fill="@"></path>'],
    ["a", '<path d="M103 62L109.24 79.76L127 86L109.24 92.24L103 110L96.76 92.24L79 86L96.76 79.76Z" fill="@"></path>'],
  ],
  oil: [
    ["a", '<ellipse cx="64" cy="106" rx="56" ry="14" fill="@"></ellipse>'],
    ["k", '<ellipse cx="64" cy="100" rx="37" ry="11" fill="@"></ellipse>'],
    ["m", '<path d="M64 8C46 36 34 50 34 68A30 30 0 0 0 64 98Z" fill="@"></path>'],
    ["s", '<path d="M64 8C82 36 94 50 94 68A30 30 0 0 1 64 98Z" fill="@"></path>'],
    [
      "k",
      '<path d="M46 68A18 18 0 0 0 58 84" fill="none" stroke="@" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"></path>',
    ],
  ],
  spikes: [
    ["m", '<path d="M28 30V84H13Z" fill="@"></path>'],
    ["s", '<path d="M28 30V84H43Z" fill="@"></path>'],
    ["m", '<path d="M64 14V84H49Z" fill="@"></path>'],
    ["s", '<path d="M64 14V84H79Z" fill="@"></path>'],
    ["m", '<path d="M100 30V84H85Z" fill="@"></path>'],
    ["s", '<path d="M100 30V84H115Z" fill="@"></path>'],
    ["m", '<rect x="8" y="90" width="112" height="20" rx="4" fill="@"></rect>'],
    ["a", '<path d="M22 90H34L26 110H14Z" fill="@"></path>'],
    ["a", '<path d="M50 90H62L54 110H42Z" fill="@"></path>'],
    ["a", '<path d="M78 90H90L82 110H70Z" fill="@"></path>'],
    ["a", '<path d="M106 90H118L110 110H98Z" fill="@"></path>'],
  ],
  barrier: [
    ["m", '<path d="M36 18H92L95 38H33Z" fill="@"></path>'],
    ["m", '<path d="M29 64H99L118 92V110H10V92Z" fill="@"></path>'],
    ["s", '<path d="M18 80H110L118 92V110H10V92Z" fill="@"></path>'],
    ["a", '<path d="M32 42H46L36 60H29Z" fill="@"></path>'],
    ["m", '<path d="M52 42H62L52 60H42Z" fill="@"></path>'],
    ["a", '<path d="M68 42H80L70 60H58Z" fill="@"></path>'],
    ["m", '<path d="M86 42H95L99 60H76Z" fill="@"></path>'],
  ],
  mine: [
    ["a", '<circle cx="64" cy="22" r="10" fill="@"></circle>'],
    ["m", '<rect x="54" y="36" width="20" height="12" rx="3" fill="@"></rect>'],
    ["m", '<path d="M64 52C92 52 108 66 112 82H16C20 66 36 52 64 52Z" fill="@"></path>'],
    ["s", '<rect x="6" y="87" width="116" height="20" rx="10" fill="@"></rect>'],
    ["k", '<rect x="26" y="93" width="14" height="8" rx="3" fill="@"></rect>'],
    ["k", '<rect x="57" y="93" width="14" height="8" rx="3" fill="@"></rect>'],
    ["k", '<rect x="88" y="93" width="14" height="8" rx="3" fill="@"></rect>'],
  ],
  boost: [
    ["s", '<path d="M8 26H30L56 64L30 102H8L34 64Z" fill="@"></path>'],
    ["m", '<path d="M40 26H62L88 64L62 102H40L66 64Z" fill="@"></path>'],
    ["a", '<path d="M72 26H94L120 64L94 102H72L98 64Z" fill="@"></path>'],
  ],
};

/** The drawing of an item without the <svg> wrapper. */
export function glyphBody(id: ItemId): string {
  const c = KIND_COLORS[ITEM_KIND[id]];
  const fill: Record<Role, string> = { m: c.main, s: c.shade, a: "#ffffff", k: "#15181d" };
  return GLYPHS[id].map(([role, svg]) => svg.replaceAll("@", fill[role])).join("");
}

export const wrapSvg = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">${body}</svg>`;
