/** Chain shot icon: two dark iron weights on a taut chain, spinning (motion arcs), flying up-right. */
export const CHAINSHOT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-chain-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<radialGradient id="ic-chain-ball" cx="0.35" cy="0.3" r="0.8"><stop offset="0" stop-color="#9aa2ae"/><stop offset="0.35" stop-color="#4a505a"/><stop offset="1" stop-color="#14171c"/></radialGradient>
<linearGradient id="ic-chain-link" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c9ced6"/><stop offset="1" stop-color="#5d636d"/></linearGradient>
</defs>
<ellipse cx="64" cy="116" rx="40" ry="5" fill="#000" opacity="0.5" filter="url(#ic-chain-blur)"/>
<path d="M22 84 A46 46 0 0 1 64 22" fill="none" stroke="#ffd24a" stroke-width="3" stroke-linecap="round" opacity="0.55" stroke-dasharray="2 7"/>
<path d="M106 44 A46 46 0 0 1 64 106" fill="none" stroke="#ffd24a" stroke-width="3" stroke-linecap="round" opacity="0.55" stroke-dasharray="2 7"/>
<g stroke="#0d1117" stroke-width="2" fill="url(#ic-chain-link)">
<rect x="41" y="73" width="14" height="8" rx="4" transform="rotate(-38 48 77)"/>
<rect x="53" y="59" width="14" height="8" rx="4" transform="rotate(-38 60 63) rotate(90 60 63)"/>
<rect x="62" y="52" width="14" height="8" rx="4" transform="rotate(-38 69 56)"/>
<rect x="72" y="45" width="14" height="8" rx="4" transform="rotate(-38 79 49) rotate(90 79 49)"/>
</g>
<circle cx="30" cy="94" r="17" fill="url(#ic-chain-ball)" stroke="#0d1117" stroke-width="2"/>
<circle cx="98" cy="34" r="17" fill="url(#ic-chain-ball)" stroke="#0d1117" stroke-width="2"/>
<path d="M22 88 A10 10 0 0 1 30 82" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity="0.5"/>
<path d="M90 28 A10 10 0 0 1 98 22" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity="0.5"/>
<circle cx="64" cy="64" r="4.5" fill="#ffd24a" stroke="#0d1117" stroke-width="1.5"/>
</svg>`;
