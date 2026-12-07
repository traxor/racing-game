/** Seeker missile icon: white-grey airframe, glossy seeker, red band, swept fins, hot nozzle. Points up-right. */
export const MISSILE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-missile-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3.2"/></filter>
<filter id="ic-missile-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.2"/></filter>
<linearGradient id="ic-missile-body" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#f6f8fa"/><stop offset="0.35" stop-color="#d3d8de"/><stop offset="0.75" stop-color="#8f98a3"/><stop offset="1" stop-color="#58606a"/></linearGradient>
<linearGradient id="ic-missile-fin" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#aab2bc"/><stop offset="1" stop-color="#4d5560"/></linearGradient>
<linearGradient id="ic-missile-band" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#e5503c"/><stop offset="0.5" stop-color="#b8281c"/><stop offset="1" stop-color="#6e140e"/></linearGradient>
<radialGradient id="ic-missile-nose" cx="0.35" cy="0.3" r="0.8">
<stop offset="0" stop-color="#6b7684"/><stop offset="0.5" stop-color="#262d38"/><stop offset="1" stop-color="#0e1218"/></radialGradient>
<radialGradient id="ic-missile-core" cx="0.5" cy="0.5" r="0.5">
<stop offset="0" stop-color="#ffffff"/><stop offset="0.35" stop-color="#8fd8ff"/><stop offset="1" stop-color="#3a8cff" stop-opacity="0"/></radialGradient>
<linearGradient id="ic-missile-plume" x1="1" y1="0" x2="0" y2="0">
<stop offset="0" stop-color="#ffd27a"/><stop offset="0.45" stop-color="#ff8a2a"/><stop offset="1" stop-color="#ff4a10" stop-opacity="0"/></linearGradient>
</defs>
<g transform="translate(64 64) scale(1.38) translate(-62 -62)">
<ellipse cx="66" cy="112" rx="40" ry="5.5" fill="#000" opacity="0.5" filter="url(#ic-missile-blur)"/>
<g transform="rotate(-35 62 64)">
<path d="M26 64 C16 58 6 56 0 64 C6 72 16 70 26 64Z" fill="url(#ic-missile-plume)" filter="url(#ic-missile-glow)"/>
<path d="M26 64 C18 61 10 61 4 64 C10 67 18 67 26 64Z" fill="#ffe2a0"/>
<path d="M26 56 L22 60 L22 68 L26 72Z" fill="#2a3038" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<ellipse cx="25" cy="64" rx="7" ry="5" fill="url(#ic-missile-core)"/>
<path d="M34 54 L30 33 L52 53Z" fill="url(#ic-missile-fin)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M34 74 L30 95 L52 75Z" fill="url(#ic-missile-fin)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M36 70 L50 82 L58 76 L50 70Z" fill="#7b838d" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M34 54 L30 33" stroke="#ff6a2b" stroke-width="1.8" opacity="0.8"/>
<rect x="26" y="52" width="72" height="24" rx="5" fill="url(#ic-missile-body)" stroke="#0d1117" stroke-width="2"/>
<rect x="74" y="52" width="9" height="24" fill="url(#ic-missile-band)" stroke="#0d1117" stroke-width="1.6"/>
<path d="M50 53 V75 M64 53 V75" stroke="#59616b" stroke-width="1.6"/>
<rect x="30" y="56" width="62" height="4" rx="2" fill="#fff" opacity="0.6"/>
<circle cx="40" cy="64" r="1.8" fill="#4b525c"/><circle cx="57" cy="64" r="1.8" fill="#4b525c"/><circle cx="68" cy="64" r="1.8" fill="#4b525c"/>
<path d="M28 74.5 H96" stroke="#ff6a2b" stroke-width="2" opacity="0.7"/>
<path d="M98 52 C110 53 122 58 124 64 C122 70 110 75 98 76Z" fill="url(#ic-missile-nose)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<ellipse cx="108" cy="58" rx="6" ry="2.6" fill="#fff" opacity="0.85" transform="rotate(-12 108 58)"/>
<circle cx="116" cy="62" r="1.6" fill="#cfe9ff"/>
</g>
</g>
</svg>`;
