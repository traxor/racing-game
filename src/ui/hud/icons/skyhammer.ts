/** Skyhammer icon (v26): a top-attack missile diving nose-down onto a red target ring with crosshair ticks, falling chevrons and a smoke column above. */
export const SKYHAMMER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-sky-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<linearGradient id="ic-sky-body" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f4f6f9"/><stop offset="0.45" stop-color="#cfd5dc"/><stop offset="1" stop-color="#5f6a76"/></linearGradient>
<linearGradient id="ic-sky-smoke" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c3c9d1" stop-opacity="0"/><stop offset="1" stop-color="#c3c9d1" stop-opacity="0.7"/></linearGradient>
<radialGradient id="ic-sky-nose" cx="0.4" cy="0.25" r="0.85"><stop offset="0" stop-color="#ffd9c4"/><stop offset="0.45" stop-color="#ff5a3a"/><stop offset="1" stop-color="#6a1408"/></radialGradient>
</defs>
<ellipse cx="64" cy="113" rx="44" ry="7" fill="none" stroke="#ff4a3a" stroke-width="4" opacity="0.95"/>
<ellipse cx="64" cy="113" rx="24" ry="3.8" fill="none" stroke="#ff4a3a" stroke-width="3" opacity="0.8"/>
<path d="M14 113H28M100 113H114M64 104V108" stroke="#ff4a3a" stroke-width="3" stroke-linecap="round" opacity="0.9"/>
<ellipse cx="64" cy="119" rx="46" ry="4" fill="#000" opacity="0.45" filter="url(#ic-sky-blur)"/>
<path d="M57 4 Q51 14 60 22 Q52 30 60 40 L68 40 Q76 30 68 22 Q77 14 71 4Z" fill="url(#ic-sky-smoke)"/>
<path d="M48 66 L35 44 L51 52Z" fill="#434b57" stroke="#0d1117" stroke-width="2.2" stroke-linejoin="round"/>
<path d="M80 66 L93 44 L77 52Z" fill="#434b57" stroke="#0d1117" stroke-width="2.2" stroke-linejoin="round"/>
<path d="M50 78 L40 86 L52 84ZM78 78 L88 86 L76 84Z" fill="#59616d" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<rect x="52" y="34" width="24" height="52" rx="5" fill="url(#ic-sky-body)" stroke="#0d1117" stroke-width="2.4"/>
<rect x="52" y="54" width="24" height="9" fill="#ff5a3a" stroke="#0d1117" stroke-width="2"/>
<rect x="52" y="40" width="24" height="4" fill="#ff5a3a" stroke="#0d1117" stroke-width="1.5"/>
<path d="M52 86 Q54 100 64 106 Q74 100 76 86Z" fill="url(#ic-sky-nose)" stroke="#0d1117" stroke-width="2.4" stroke-linejoin="round"/>
<path d="M26 22 L34 30 L42 22M26 34 L34 42 L42 34" fill="none" stroke="#ff4a3a" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" opacity="0.85"/>
<path d="M86 22 L94 30 L102 22M86 34 L94 42 L102 34" fill="none" stroke="#ff4a3a" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" opacity="0.85"/>
</svg>`;
