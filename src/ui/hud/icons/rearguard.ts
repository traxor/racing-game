/** Rear guard icon: curved armour shell with a hex energy edge, and the translucent 120 degree sector behind it. */
const CX = 98;
const CY = 64;
const pt = (r: number, deg: number): string => {
  const a = (deg * Math.PI) / 180;
  return `${(CX + r * Math.cos(a)).toFixed(1)} ${(CY - r * Math.sin(a)).toFixed(1)}`;
};
const hex = (cx: number, cy: number, r: number): string => {
  const p: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i + Math.PI / 6;
    p.push(`${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`);
  }
  return `<polygon points="${p.join(" ")}"/>`;
};
const hexes: string[] = [];
for (let i = 0; i < 7; i++) {
  const a = ((126 + i * 18) * Math.PI) / 180;
  hexes.push(hex(CX + 44 * Math.cos(a), CY - 44 * Math.sin(a), 4.6));
}
const R1 = 52;
const R0 = 36;
export const REARGUARD_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-guard-blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3"/></filter>
<radialGradient id="ic-guard-sector" cx="${CX / 128}" cy="0.5" r="0.7" gradientUnits="objectBoundingBox"><stop offset="0.3" stop-color="#9fb4c8" stop-opacity="0.04"/><stop offset="1" stop-color="#9fd0ff" stop-opacity="0.34"/></radialGradient>
<linearGradient id="ic-guard-shell" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d3dbe3"/><stop offset="0.35" stop-color="#8d9aa8"/><stop offset="1" stop-color="#3b434c"/></linearGradient>
<linearGradient id="ic-guard-bumper" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a626b"/><stop offset="1" stop-color="#1e2227"/></linearGradient>
</defs>
<path d="M${CX} ${CY} L${pt(78, 120)} A78 78 0 0 0 ${pt(78, 240)}Z" fill="url(#ic-guard-sector)" stroke="#9fd0ff" stroke-width="1.8" stroke-dasharray="5 4" stroke-opacity="0.7" stroke-linejoin="round"/>
<ellipse cx="62" cy="118" rx="36" ry="4.5" fill="#000" opacity="0.45" filter="url(#ic-guard-blur)"/>
<path d="M${pt(R1, 120)} A${R1} ${R1} 0 0 0 ${pt(R1, 240)} L${pt(R0, 240)} A${R0} ${R0} 0 0 1 ${pt(R0, 120)}Z" fill="#9fd0ff" opacity="0.5" filter="url(#ic-guard-blur)" transform="translate(-2 0)"/>
<path d="M${pt(R1, 120)} A${R1} ${R1} 0 0 0 ${pt(R1, 240)} L${pt(R0, 240)} A${R0} ${R0} 0 0 1 ${pt(R0, 120)}Z" fill="url(#ic-guard-shell)" stroke="#0d1117" stroke-width="2.4" stroke-linejoin="round"/>
<path d="M${pt(R1 - 3, 122)} A${R1 - 3} ${R1 - 3} 0 0 0 ${pt(R1 - 3, 196)}" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity="0.7"/>
<path d="M${pt(R0 + 4, 124)} A${R0 + 4} ${R0 + 4} 0 0 0 ${pt(R0 + 4, 236)}" fill="none" stroke="#1d2228" stroke-width="2" opacity="0.6"/>
<g fill="#7fe0ff" fill-opacity="0.25" stroke="#bff0ff" stroke-width="1.6" stroke-opacity="0.95">${hexes.join("")}</g>
<g fill="url(#ic-guard-bumper)" stroke="#0d1117" stroke-width="2"><rect x="${CX - 10}" y="46" width="20" height="36" rx="5"/></g>
<rect x="${CX - 7}" y="49" width="3" height="30" rx="1.5" fill="#fff" opacity="0.3"/>
<circle cx="${CX + 2}" cy="53" r="2" fill="#ff4a3a"/><circle cx="${CX + 2}" cy="75" r="2" fill="#ff4a3a"/>
<path d="M${pt(R1 - 1, 120)} A${R1 - 1} ${R1 - 1} 0 0 0 ${pt(R1 - 1, 240)}" fill="none" stroke="#9fb4c8" stroke-width="1.8" opacity="0.8"/>
</svg>`;
