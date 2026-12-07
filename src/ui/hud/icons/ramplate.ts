/** Ram plate icon: angled armoured steel plate, bolted, brushed, scuffed, with a reinforced lower lip. */
const bolt = (x: number, y: number): string =>
  `<circle cx="${x}" cy="${y}" r="3.2" fill="url(#ic-ram-bolt)" stroke="#0d1117" stroke-width="1.5"/><circle cx="${x - 0.8}" cy="${y - 0.8}" r="1" fill="#fff" opacity="0.8"/>`;
export const RAMPLATE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-ram-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3.2"/></filter>
<linearGradient id="ic-ram-face" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d4d9df"/><stop offset="0.3" stop-color="#9ea5ad"/><stop offset="0.6" stop-color="#7a828b"/><stop offset="1" stop-color="#4a5058"/></linearGradient>
<linearGradient id="ic-ram-top" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#c9ced5"/><stop offset="1" stop-color="#f2f4f7"/></linearGradient>
<linearGradient id="ic-ram-side" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#4e555d"/><stop offset="1" stop-color="#262a30"/></linearGradient>
<linearGradient id="ic-ram-lip" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#868d96"/><stop offset="0.3" stop-color="#555b63"/><stop offset="1" stop-color="#25292e"/></linearGradient>
<radialGradient id="ic-ram-bolt" cx="0.35" cy="0.3" r="0.8"><stop offset="0" stop-color="#e5e8ec"/><stop offset="1" stop-color="#4d535b"/></radialGradient>
<clipPath id="ic-ram-clip"><path d="M12 34 L88 22 V82 L12 96Z"/></clipPath>
</defs>
<ellipse cx="60" cy="116" rx="48" ry="5.5" fill="#000" opacity="0.5" filter="url(#ic-ram-blur)"/>
<path d="M88 22 L112 36 V92 L88 82Z" fill="url(#ic-ram-side)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M12 34 L88 22 L112 36 L36 48Z" fill="url(#ic-ram-top)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M12 34 L88 22 V82 L12 96Z" fill="url(#ic-ram-face)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<g clip-path="url(#ic-ram-clip)">
<path d="M10 52 L90 38 M10 62 L90 50 M10 72 L90 62" stroke="#fff" stroke-width="1.6" opacity="0.22"/>
<path d="M18 40 L50 84 L40 90Z" fill="#fff" opacity="0.2"/>
<path d="M24 56 L44 52 M52 70 L70 66 M30 78 L38 77" stroke="#2c3138" stroke-width="2" opacity="0.7"/>
<path d="M60 36 L72 56" stroke="#e8ebee" stroke-width="2" opacity="0.8"/>
<path d="M56 46 l6 10 l-5 3z" fill="#2c3138" opacity="0.5"/>
</g>
<path d="M12 62 L88 52" stroke="#2b3036" stroke-width="2.4"/>
<path d="M12 96 L88 82 L112 92 L36 108Z" fill="url(#ic-ram-lip)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M14 98 L86 84.5" stroke="#fff" stroke-width="2" opacity="0.5"/>
<path d="M14 81 L88 69" stroke="#c8ced6" stroke-width="2" opacity="0.8"/>
${bolt(22, 42)}${bolt(52, 37)}${bolt(80, 33)}${bolt(22, 86)}${bolt(52, 81)}${bolt(80, 77)}
<path d="M90 36 L106 46 M90 58 L106 66" stroke="#fff" stroke-width="1.6" opacity="0.15"/>
</svg>`;
