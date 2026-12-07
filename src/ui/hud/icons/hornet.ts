/** Hornet icon: boxy 6-cell micro-missile launcher at an angle, hazard-tipped noses, one cell firing. */
const cellX = [32, 52, 72];
const cellY = [66, 90];
const nose = (x: number, y: number): string => `
<circle cx="${x}" cy="${y}" r="9" fill="url(#ic-hornet-hole)" stroke="#0d1117" stroke-width="2"/>
<circle cx="${x}" cy="${y}" r="6" fill="url(#ic-hornet-nose)" stroke="#0d1117" stroke-width="1.6"/>
<path d="M${x - 5} ${y - 1} L${x - 1} ${y - 5} M${x + 1} ${y + 5} L${x + 5} ${y + 1}" stroke="#14110a" stroke-width="2.2"/>
<circle cx="${x - 2}" cy="${y - 2}" r="1.4" fill="#fff" opacity="0.8"/>`;
export const HORNET_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-hornet-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<filter id="ic-hornet-glow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="3"/></filter>
<linearGradient id="ic-hornet-front" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7a8088"/><stop offset="0.5" stop-color="#4c525a"/><stop offset="1" stop-color="#2c3036"/></linearGradient>
<linearGradient id="ic-hornet-top" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#a0a6ae"/><stop offset="1" stop-color="#6d737b"/></linearGradient>
<linearGradient id="ic-hornet-side" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3a3f46"/><stop offset="1" stop-color="#1b1e23"/></linearGradient>
<radialGradient id="ic-hornet-hole" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#0a0b0d"/></radialGradient>
<radialGradient id="ic-hornet-nose" cx="0.35" cy="0.3" r="0.8"><stop offset="0" stop-color="#fffbd0"/><stop offset="0.5" stop-color="#ffd84a"/><stop offset="1" stop-color="#8a6a10"/></radialGradient>
<radialGradient id="ic-hornet-flash" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ffffff"/><stop offset="0.3" stop-color="#ffe27a"/><stop offset="0.7" stop-color="#ff8a2a" stop-opacity="0.8"/><stop offset="1" stop-color="#ff5a10" stop-opacity="0"/></radialGradient>
</defs>
<ellipse cx="62" cy="116" rx="46" ry="5" fill="#000" opacity="0.5" filter="url(#ic-hornet-blur)"/>
<path d="M80 52 L104 38 V86 L80 108Z" fill="url(#ic-hornet-side)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M12 52 L36 36 H104 L80 52Z" fill="url(#ic-hornet-top)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<rect x="12" y="52" width="68" height="56" rx="2" fill="url(#ic-hornet-front)" stroke="#0d1117" stroke-width="2"/>
<path d="M40 40 H92 M38 44 H86" stroke="#fff" stroke-width="1.6" opacity="0.4"/>
<path d="M12 78 H80" stroke="#1a1d22" stroke-width="2"/>
<path d="M82 62 L102 50 M82 84 L102 70" stroke="#ffc83a" stroke-width="2" opacity="0.55"/>
<path d="M14 54 H78" stroke="#ffc83a" stroke-width="1.8" opacity="0.7"/>
${nose(cellX[0]!, cellY[0]!)}
${nose(cellX[1]!, cellY[0]!)}
<circle cx="72" cy="66" r="9" fill="url(#ic-hornet-hole)" stroke="#0d1117" stroke-width="2"/>
${nose(cellX[0]!, cellY[1]!)}
<circle cx="52" cy="90" r="9" fill="url(#ic-hornet-hole)" stroke="#0d1117" stroke-width="2"/>
${nose(cellX[2]!, cellY[1]!)}
<g id="ic-hornet-fire">
<circle cx="72" cy="66" r="11" fill="url(#ic-hornet-flash)"/>
<path d="M72 56 L74.5 63.5 L82 62 L76.5 67 L81 73 L74 70.5 L72 77 L70 70.5 L63 73 L67.5 67 L62 62 L69.5 63.5Z" fill="url(#ic-hornet-flash)"/>
<circle cx="72" cy="66" r="2.6" fill="#fff"/>
</g>
<circle cx="18" cy="58" r="1.8" fill="#14171b"/><circle cx="74" cy="58" r="1.8" fill="#14171b"/><circle cx="18" cy="102" r="1.8" fill="#14171b"/><circle cx="74" cy="102" r="1.8" fill="#14171b"/>
</svg>`;
