/** Barrier icon: concrete jersey barrier in 3/4 view with red/white reflective chevron panels and chipped edges. */
// End profile of the barrier (faces the viewer) and the depth offset of the long body.
const P: Array<[number, number]> = [
  [8, 108],
  [8, 96],
  [15, 78],
  [20, 44],
  [23, 26],
  [41, 26],
  [44, 44],
  [49, 78],
  [56, 96],
  [56, 108],
];
const D: [number, number] = [56, -16];
const poly = (pts: Array<[number, number]>): string => pts.map((p) => p.join(" ")).join(" L");
const back = P.map(([x, y]) => [x + D[0], y + D[1]] as [number, number]);
const stripes = (x: number, y: number, w: number, h: number, skew: number): string => {
  let s = "";
  for (let i = -2; i < 8; i++) {
    const x0 = x + i * 10;
    if (i % 2 === 0)
      s += `<path d="M${x0} ${y + h} L${x0 + 6} ${y + h} L${x0 + 6 + skew} ${y} L${x0 + skew} ${y}Z" fill="#d6372b"/>`;
  }
  return `<rect x="${x - 4}" y="${y}" width="${w + 8}" height="${h}" fill="#f4f4f0"/>${s}`;
};
// Chevron panel on the long right face, mapped from (u along depth, v down the face) to the 3/4 projection.
const mapUV = (u: number, v: number): string => {
  const x = 41 + u * 56 + v * 8;
  const y = 26 - u * 16 + v * 52;
  return `${x.toFixed(1)} ${y.toFixed(1)}`;
};
let sidePanel = `<path d="M${mapUV(0.06, 0.12)} L${mapUV(0.94, 0.12)} L${mapUV(0.94, 0.88)} L${mapUV(0.06, 0.88)}Z" fill="#f6f6f2" stroke="#0d1117" stroke-width="1.8" stroke-linejoin="round"/>`;
for (let i = 0; i < 6; i++) {
  const u = 0.1 + i * 0.14;
  sidePanel += `<path d="M${mapUV(u, 0.12)} L${mapUV(u + 0.07, 0.12)} L${mapUV(u + 0.07 + 0.07, 0.88)} L${mapUV(u + 0.07, 0.88)}Z" fill="#d6372b"/>`;
}
sidePanel += `<path d="M${mapUV(0.06, 0.12)} L${mapUV(0.94, 0.12)} L${mapUV(0.94, 0.88)} L${mapUV(0.06, 0.88)}Z" fill="none" stroke="#0d1117" stroke-width="1.8" stroke-linejoin="round"/>`;
export const BARRIER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-bar-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3.2"/></filter>
<linearGradient id="ic-bar-face" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d9d9d2"/><stop offset="0.5" stop-color="#b0b0a8"/><stop offset="1" stop-color="#7d7d77"/></linearGradient>
<linearGradient id="ic-bar-side" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a3a39d"/><stop offset="1" stop-color="#5f5f5b"/></linearGradient>
<linearGradient id="ic-bar-top" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#d0d0ca"/><stop offset="1" stop-color="#f8f8f4"/></linearGradient>
<linearGradient id="ic-bar-base" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#1d1f1c" stop-opacity="0.65"/></linearGradient>
<clipPath id="ic-bar-pf"><path d="M20 44 L22 30 L42 30 L44 44 L47 68 L17 68Z"/></clipPath>
<clipPath id="ic-bar-prof"><path d="M${poly(P)}Z"/></clipPath>
</defs>
<ellipse cx="62" cy="112" rx="56" ry="6" fill="#000" opacity="0.5" filter="url(#ic-bar-blur)"/>
<path d="M${poly([P[4]!, P[5]!])} L${poly([back[5]!, back[4]!])}Z" fill="url(#ic-bar-top)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M${poly(P.slice(5))} L${poly(back.slice(5).reverse())}Z" fill="url(#ic-bar-side)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
${sidePanel}
<path d="M${poly(P)}Z" fill="url(#ic-bar-face)" stroke="#0d1117" stroke-width="2.2" stroke-linejoin="round"/>
<g clip-path="url(#ic-bar-prof)"><rect x="0" y="84" width="70" height="30" fill="url(#ic-bar-base)"/></g>
<g clip-path="url(#ic-bar-pf)">${stripes(10, 44, 40, 24, 6)}</g>
<path d="M20 44 H44 M17.5 68 H46.5" stroke="#0d1117" stroke-width="1.8"/>
<path d="M24 28 H40" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity="0.8"/>
<path d="M17 80 L12 94 M48 82 L53 94" stroke="#fff" stroke-width="1.8" opacity="0.45"/>
<path d="M30 88 l6 -2 l3 5 l-6 3z" fill="#5a5a55" opacity="0.7"/>
<path d="M20 32 l5 4 l-4 3z" fill="#6a6a64" opacity="0.8"/>
<path d="M36 74 l-6 3 M28 100 l9 -2" stroke="#4a4a46" stroke-width="2" opacity="0.7"/>
<path d="M8 106 H56" stroke="#f2f2ee" stroke-width="1.8" opacity="0.5"/>
</svg>`;
