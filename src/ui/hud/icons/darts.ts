/** Darts icon: three staggered olive rockets with yellow tips leaving a short 3-tube pod. */
const rocket = (x0: number, y: number): string => `
<g>
<path d="M${x0} ${y - 6} L${x0 - 8} ${y - 15} L${x0 + 12} ${y - 6}Z M${x0} ${y + 6} L${x0 - 8} ${y + 15} L${x0 + 12} ${y + 6}Z" fill="url(#ic-darts-fin)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M${x0 - 4} ${y} C${x0 - 12} ${y - 3} ${x0 - 14} ${y + 3} ${x0 - 4} ${y}Z" fill="#ff9a2a" filter="url(#ic-darts-glow)"/>
<rect x="${x0}" y="${y - 7}" width="38" height="14" fill="url(#ic-darts-body)" stroke="#0d1117" stroke-width="2"/>
<path d="M${x0 + 38} ${y - 7} C${x0 + 48} ${y - 6} ${x0 + 54} ${y - 2} ${x0 + 56} ${y} C${x0 + 54} ${y + 2} ${x0 + 48} ${y + 6} ${x0 + 38} ${y + 7}Z" fill="url(#ic-darts-tip)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<rect x="${x0 + 6}" y="${y - 5}" width="30" height="2.6" rx="1.3" fill="#fff" opacity="0.35"/>
<path d="M${x0 + 22} ${y - 7} V${y + 7}" stroke="#2b3220" stroke-width="1.6"/>
<rect x="${x0 + 28}" y="${y - 7}" width="4" height="14" fill="#1a1d14" opacity="0.6"/>
</g>`;
export const DARTS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-darts-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<filter id="ic-darts-glow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="1.6"/></filter>
<linearGradient id="ic-darts-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9aa370"/><stop offset="0.4" stop-color="#6b7449"/><stop offset="1" stop-color="#363d24"/></linearGradient>
<linearGradient id="ic-darts-fin" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c8558"/><stop offset="1" stop-color="#2f351f"/></linearGradient>
<linearGradient id="ic-darts-tip" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff0a0"/><stop offset="0.45" stop-color="#ffd24a"/><stop offset="1" stop-color="#b98a14"/></linearGradient>
<linearGradient id="ic-darts-pod" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#5e6659"/><stop offset="0.3" stop-color="#8b9382"/><stop offset="1" stop-color="#3a4036"/></linearGradient>
<radialGradient id="ic-darts-hole" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#05070a"/><stop offset="1" stop-color="#1c2118"/></radialGradient>
</defs>
<ellipse cx="62" cy="116" rx="46" ry="5" fill="#000" opacity="0.5" filter="url(#ic-darts-blur)"/>
${rocket(66, 26)}
${rocket(52, 62)}
${rocket(74, 98)}
<rect x="8" y="10" width="32" height="108" rx="8" fill="url(#ic-darts-pod)" stroke="#0d1117" stroke-width="2"/>
<rect x="12" y="14" width="5" height="100" rx="2.5" fill="#fff" opacity="0.28"/>
<ellipse cx="30" cy="26" rx="8" ry="11" fill="url(#ic-darts-hole)" stroke="#0d1117" stroke-width="2"/>
<ellipse cx="30" cy="62" rx="8" ry="11" fill="url(#ic-darts-hole)" stroke="#0d1117" stroke-width="2"/>
<ellipse cx="30" cy="98" rx="8" ry="11" fill="url(#ic-darts-hole)" stroke="#0d1117" stroke-width="2"/>
<path d="M10 44 H38 M10 80 H38" stroke="#262b22" stroke-width="2"/>
<circle cx="14" cy="14" r="1.8" fill="#222"/><circle cx="14" cy="114" r="1.8" fill="#222"/>
<path d="M9 16 V108" stroke="#ffd24a" stroke-width="1.8" opacity="0.7"/>
</svg>`;
