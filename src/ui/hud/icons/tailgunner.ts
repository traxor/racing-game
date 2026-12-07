/** Tail-gunner icon: a missile flying backward (left) off a car tail, with a curved trail and a cyan seeker. */
export const TAILGUNNER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-tail-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<filter id="ic-tail-soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="1.8"/></filter>
<linearGradient id="ic-tail-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f2f5f8"/><stop offset="0.4" stop-color="#cdd3da"/><stop offset="1" stop-color="#66707b"/></linearGradient>
<linearGradient id="ic-tail-fin" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a5adb8"/><stop offset="1" stop-color="#454d58"/></linearGradient>
<radialGradient id="ic-tail-nose" cx="0.4" cy="0.3" r="0.8"><stop offset="0" stop-color="#b8f0ff"/><stop offset="0.45" stop-color="#2aa6d8"/><stop offset="1" stop-color="#0a3a52"/></radialGradient>
<linearGradient id="ic-tail-car" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a6370"/><stop offset="0.5" stop-color="#2d343e"/><stop offset="1" stop-color="#12161c"/></linearGradient>
<linearGradient id="ic-tail-trail" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#5ad0ff" stop-opacity="0"/><stop offset="0.5" stop-color="#9ae4ff" stop-opacity="0.65"/><stop offset="1" stop-color="#ffffff" stop-opacity="0.9"/></linearGradient>
<radialGradient id="ic-tail-lamp" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ff7060"/><stop offset="1" stop-color="#ff2a20" stop-opacity="0"/></radialGradient>
</defs>
<ellipse cx="64" cy="115" rx="52" ry="5" fill="#000" opacity="0.5" filter="url(#ic-tail-blur)"/>
<path d="M98 76 Q126 62 106 30" fill="none" stroke="#5ad0ff" stroke-width="7" stroke-linecap="round" opacity="0.9"/>
<path d="M98 76 Q126 62 106 30" fill="none" stroke="#e6f8ff" stroke-width="2.4" stroke-linecap="round"/>
<path d="M96 22 L112 30 L96 38Z" fill="#e6f8ff" stroke="#0d1117" stroke-width="2" stroke-linejoin="round" transform="rotate(-20 104 30)"/>
<g transform="translate(-4 -2) rotate(6 60 42)">
<path d="M104 42 L122 34 L122 50Z" fill="#ffb347" filter="url(#ic-tail-soft)" opacity="0.9"/>
<path d="M84 26 L96 6 L104 32Z" fill="url(#ic-tail-fin)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M84 58 L96 78 L104 52Z" fill="url(#ic-tail-fin)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<rect x="34" y="26" width="72" height="32" rx="6" fill="url(#ic-tail-body)" stroke="#0d1117" stroke-width="2.4"/>
<rect x="40" y="31" width="58" height="5" rx="2.5" fill="#fff" opacity="0.65"/>
<rect x="68" y="26" width="12" height="32" fill="#2aa6d8" stroke="#0d1117" stroke-width="2"/>
<path d="M36 56 H104" stroke="#5ad0ff" stroke-width="2.4" opacity="0.8"/>
<path d="M34 26 C22 27 10 34 6 42 C10 50 22 57 34 58Z" fill="url(#ic-tail-nose)" stroke="#0d1117" stroke-width="2.4" stroke-linejoin="round"/>
<ellipse cx="20" cy="33" rx="7" ry="3" fill="#fff" opacity="0.85" transform="rotate(16 20 33)"/>
</g>
<path d="M60 90 L72 80 H114 L124 92 V108 H60Z" fill="url(#ic-tail-car)" stroke="#0d1117" stroke-width="2.4" stroke-linejoin="round"/>
<path d="M76 82 H110 L116 92 H72Z" fill="#7aa6bd" opacity="0.6" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<rect x="60" y="94" width="14" height="8" rx="2" fill="#ff4a3a" stroke="#0d1117" stroke-width="2"/>
<rect x="110" y="94" width="14" height="8" rx="2" fill="#ff4a3a" stroke="#0d1117" stroke-width="2"/>
<circle cx="78" cy="108" r="9" fill="#14181e" stroke="#0d1117" stroke-width="2"/>
<circle cx="106" cy="108" r="9" fill="#14181e" stroke="#0d1117" stroke-width="2"/>
</svg>`;
