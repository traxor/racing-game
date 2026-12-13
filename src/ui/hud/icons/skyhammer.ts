/** Skyhammer icon (v26 placeholder): a tall missile pointing straight down at a red target ring, with a small smoke column above. */
export const SKYHAMMER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-sky-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<linearGradient id="ic-sky-body" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f2f5f8"/><stop offset="0.5" stop-color="#cdd3da"/><stop offset="1" stop-color="#66707b"/></linearGradient>
<radialGradient id="ic-sky-nose" cx="0.4" cy="0.3" r="0.8"><stop offset="0" stop-color="#ffd0b8"/><stop offset="0.45" stop-color="#ff5a3a"/><stop offset="1" stop-color="#6a1408"/></radialGradient>
</defs>
<ellipse cx="64" cy="112" rx="40" ry="6" fill="none" stroke="#ff4a3a" stroke-width="4" opacity="0.9"/>
<ellipse cx="64" cy="112" rx="22" ry="3.4" fill="none" stroke="#ff4a3a" stroke-width="3" opacity="0.75"/>
<ellipse cx="64" cy="118" rx="44" ry="4" fill="#000" opacity="0.45" filter="url(#ic-sky-blur)"/>
<path d="M58 6 Q50 18 62 28 Q52 36 64 44 L70 44 Q78 34 68 26 Q78 16 66 6Z" fill="#b7bcc4" opacity="0.55"/>
<path d="M50 62 L38 42 L52 48Z" fill="#454d58" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M78 62 L90 42 L76 48Z" fill="#454d58" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<rect x="52" y="30" width="24" height="52" rx="5" fill="url(#ic-sky-body)" stroke="#0d1117" stroke-width="2.4"/>
<rect x="52" y="52" width="24" height="8" fill="#ff5a3a" stroke="#0d1117" stroke-width="2"/>
<path d="M52 82 L64 106 L76 82Z" fill="url(#ic-sky-nose)" stroke="#0d1117" stroke-width="2.4" stroke-linejoin="round"/>
</svg>`;
