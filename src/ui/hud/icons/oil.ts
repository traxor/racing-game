/** Oil icon: dented steel drum on its side with a glossy black slick and rainbow sheen spreading from it. */
export const OIL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-oil-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<linearGradient id="ic-oil-drum" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b6bcc6"/><stop offset="0.2" stop-color="#7e8693"/><stop offset="0.65" stop-color="#454c57"/><stop offset="1" stop-color="#1f2329"/></linearGradient>
<linearGradient id="ic-oil-rib" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d4d9e0"/><stop offset="0.4" stop-color="#7a828e"/><stop offset="1" stop-color="#2a2e35"/></linearGradient>
<radialGradient id="ic-oil-slick" cx="0.4" cy="0.4" r="0.75"><stop offset="0" stop-color="#2a2d36"/><stop offset="0.6" stop-color="#0b0c10"/><stop offset="1" stop-color="#000"/></radialGradient>
<linearGradient id="ic-oil-sheen" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff4fd0" stop-opacity="0"/><stop offset="0.25" stop-color="#ff4fd0" stop-opacity="0.55"/><stop offset="0.45" stop-color="#4fe0ff" stop-opacity="0.55"/><stop offset="0.65" stop-color="#ffe14f" stop-opacity="0.5"/><stop offset="0.85" stop-color="#7a5aff" stop-opacity="0.45"/><stop offset="1" stop-color="#7a5aff" stop-opacity="0"/></linearGradient>
<radialGradient id="ic-oil-end" cx="0.4" cy="0.35" r="0.8"><stop offset="0" stop-color="#9aa1ac"/><stop offset="1" stop-color="#2d3239"/></radialGradient>
<clipPath id="ic-oil-slickclip"><path d="M64 70 C40 76 10 84 10 100 C10 116 44 118 76 116 C112 114 122 104 118 92 C114 80 96 74 80 70Z"/></clipPath>
</defs>
<path d="M64 70 C40 76 10 84 10 100 C10 116 44 118 76 116 C112 114 122 104 118 92 C114 80 96 74 80 70Z" fill="url(#ic-oil-slick)" stroke="#0d1117" stroke-width="2"/>
<g clip-path="url(#ic-oil-slickclip)">
<path d="M10 120 L60 70 L128 80 L128 120Z" fill="url(#ic-oil-sheen)"/>
<path d="M18 100 C40 90 70 94 100 100" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity="0.4" fill="none"/>
<ellipse cx="38" cy="102" rx="9" ry="2.6" fill="#fff" opacity="0.28"/>
</g>
<path d="M82 66 C82 78 88 84 96 86" fill="none" stroke="#000" stroke-width="7" stroke-linecap="round"/>
<ellipse cx="42" cy="66" rx="34" ry="5" fill="#000" opacity="0.4" filter="url(#ic-oil-blur)"/>
<rect x="12" y="12" width="62" height="52" rx="5" fill="url(#ic-oil-drum)" stroke="#0d1117" stroke-width="2"/>
<rect x="30" y="11" width="7" height="54" rx="2" fill="url(#ic-oil-rib)" stroke="#0d1117" stroke-width="1.8"/>
<rect x="50" y="11" width="7" height="54" rx="2" fill="url(#ic-oil-rib)" stroke="#0d1117" stroke-width="1.8"/>
<rect x="15" y="16" width="56" height="4" rx="2" fill="#fff" opacity="0.5"/>
<path d="M40 26 C46 30 46 40 40 46 C37 40 36 32 40 26Z" fill="#14171b" opacity="0.5"/>
<path d="M60 22 L66 30 L61 34Z" fill="#15181c" opacity="0.5"/>
<path d="M14 58 H72" stroke="#ff6a1a" stroke-width="1.8" opacity="0.7"/>
<path d="M16 38 L22 36 M18 46 L26 44" stroke="#3a2a18" stroke-width="2.2" opacity="0.7"/>
<ellipse cx="74" cy="38" rx="10" ry="26" fill="url(#ic-oil-end)" stroke="#0d1117" stroke-width="2"/>
<ellipse cx="74" cy="38" rx="6" ry="18" fill="#05060a" stroke="#0d1117" stroke-width="1.6"/>
<ellipse cx="73" cy="30" rx="2" ry="6" fill="#fff" opacity="0.4"/>
<path d="M76 56 C80 62 84 64 84 70" stroke="#0a0b0e" stroke-width="4" fill="none" stroke-linecap="round"/>
<path d="M12 12 H72" stroke="#8a8fa0" stroke-width="1.8" opacity="0.8"/>
</svg>`;
