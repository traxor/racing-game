/** Flares icon: rear dispenser block with two hot magnesium flares arcing up and away, glow and smoke trails. */
export const FLARES_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-flare-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<filter id="ic-flare-smoke" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.4"/></filter>
<linearGradient id="ic-flare-front" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6c727a"/><stop offset="0.5" stop-color="#454b52"/><stop offset="1" stop-color="#23272c"/></linearGradient>
<linearGradient id="ic-flare-top" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#a1a7af"/><stop offset="1" stop-color="#6a7078"/></linearGradient>
<linearGradient id="ic-flare-side" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#363b41"/><stop offset="1" stop-color="#181b1f"/></linearGradient>
<radialGradient id="ic-flare-core" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ffffff"/><stop offset="0.25" stop-color="#fff6c0"/><stop offset="0.6" stop-color="#ffd860" stop-opacity="0.65"/><stop offset="1" stop-color="#ffb030" stop-opacity="0"/></radialGradient>
<linearGradient id="ic-flare-trail" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#d4d4d4" stop-opacity="0.3"/><stop offset="1" stop-color="#d4d4d4" stop-opacity="0.85"/></linearGradient>
</defs>
<ellipse cx="46" cy="116" rx="40" ry="5" fill="#000" opacity="0.5" filter="url(#ic-flare-blur)"/>
<path d="M64 70 C66 44 80 34 96 26" fill="none" stroke="url(#ic-flare-trail)" stroke-width="12" stroke-linecap="round" filter="url(#ic-flare-smoke)"/>
<path d="M46 70 C46 58 70 56 88 56 C100 56 108 54 114 50" fill="none" stroke="url(#ic-flare-trail)" stroke-width="11" stroke-linecap="round" filter="url(#ic-flare-smoke)"/>
<path d="M64 70 C66 44 80 34 96 26" fill="none" stroke="#fff4c0" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="2 6" opacity="0.8"/>
<path d="M46 70 C46 58 70 56 88 56 C100 56 108 54 114 50" fill="none" stroke="#fff4c0" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="2 6" opacity="0.8"/>
<g transform="translate(10 118) scale(1.4) translate(-10 -118)">
<path d="M72 90 L88 80 V110 L72 120Z" fill="url(#ic-flare-side)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M12 90 L28 80 H88 L72 90Z" fill="url(#ic-flare-top)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<rect x="12" y="90" width="60" height="30" rx="2" fill="url(#ic-flare-front)" stroke="#0d1117" stroke-width="2"/>
<g stroke="#0d1117" stroke-width="1.8">
<ellipse cx="34" cy="85" rx="7" ry="2.8" fill="#07090b"/><ellipse cx="50" cy="85" rx="7" ry="2.8" fill="#07090b"/><ellipse cx="66" cy="85" rx="7" ry="2.8" fill="#07090b"/>
</g>
<ellipse cx="34" cy="85" rx="4" ry="1.4" fill="#ffb347"/>
<ellipse cx="50" cy="85" rx="4" ry="1.4" fill="#ffb347"/>
<rect x="14" y="108" width="56" height="4" fill="#ffd24a" opacity="0.85"/>
<path d="M14 108 L22 112 M26 108 L34 112 M38 108 L46 112 M50 108 L58 112 M62 108 L70 112" stroke="#14110a" stroke-width="2.4"/>
<path d="M14 94 H70" stroke="#fff" stroke-width="1.8" opacity="0.4"/>
<circle cx="18" cy="100" r="1.8" fill="#15181c"/><circle cx="66" cy="100" r="1.8" fill="#15181c"/>
<path d="M12 120 H72" stroke="#fff0b0" stroke-width="1.8" opacity="0.5"/>
</g>
<g>
<circle cx="96" cy="26" r="14" fill="url(#ic-flare-core)"/>
<circle cx="96" cy="26" r="4" fill="#fff"/>
<path d="M96 6 V12 M96 40 V46 M76 26 H82 M110 26 H116" stroke="#fff6c8" stroke-width="2" opacity="0.7"/>
</g>
<g>
<circle cx="114" cy="50" r="11" fill="url(#ic-flare-core)"/>
<circle cx="114" cy="50" r="3.4" fill="#fff"/>
</g>
</svg>`;
