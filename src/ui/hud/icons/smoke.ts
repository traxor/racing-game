/** Smoke icon: a rear canister venting soft grey cloud puffs that drift away and thin out. */
export const SMOKE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-smoke-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<filter id="ic-smoke-soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.2"/></filter>
<linearGradient id="ic-smoke-body" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7a8088"/><stop offset="0.45" stop-color="#4b5158"/><stop offset="1" stop-color="#23272c"/></linearGradient>
<linearGradient id="ic-smoke-cap" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b3b9c1"/><stop offset="1" stop-color="#6a7078"/></linearGradient>
<radialGradient id="ic-smoke-puff" cx="0.4" cy="0.4" r="0.7"><stop offset="0" stop-color="#f1f3f5"/><stop offset="0.6" stop-color="#c3c8ce"/><stop offset="1" stop-color="#9aa0a8"/></radialGradient>
</defs>
<ellipse cx="38" cy="116" rx="30" ry="5" fill="#000" opacity="0.5" filter="url(#ic-smoke-blur)"/>
<g filter="url(#ic-smoke-soft)">
<circle cx="98" cy="72" r="20" fill="url(#ic-smoke-puff)" opacity="0.5"/>
<circle cx="82" cy="52" r="17" fill="url(#ic-smoke-puff)" opacity="0.72"/>
<circle cx="104" cy="44" r="14" fill="url(#ic-smoke-puff)" opacity="0.5"/>
<circle cx="66" cy="38" r="13" fill="url(#ic-smoke-puff)" opacity="0.85"/>
<circle cx="52" cy="58" r="12" fill="url(#ic-smoke-puff)" opacity="0.95"/>
</g>
<path d="M30 114 V74 C30 68 34 64 40 64 H50 C56 64 60 68 60 74 V114Z" fill="url(#ic-smoke-body)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M30 74 C30 66 36 62 45 62 C54 62 60 66 60 74Z" fill="url(#ic-smoke-cap)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<rect x="30" y="92" width="30" height="6" fill="#ffd24a" opacity="0.85"/>
<path d="M30 92 L38 98 M40 92 L48 98 M50 92 L58 98" stroke="#14110a" stroke-width="2.4"/>
<path d="M34 76 V110" stroke="#fff" stroke-width="2" opacity="0.35"/>
<ellipse cx="45" cy="60" rx="5" ry="2.4" fill="#07090b"/>
</svg>`;
