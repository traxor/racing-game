/** Spikes icon: a hinged strip of dark steel caltrop spikes with yellow/black end caps, low view. */
const spike = (x: number, h: number): string => `
<path d="M${x - 14} 88 L${x + 1} ${88 - h} L${x + 4} 90 Z" fill="url(#ic-spk-l)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M${x + 4} 90 L${x + 1} ${88 - h} L${x + 18} 86 Z" fill="url(#ic-spk-r)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M${x - 8} 80 L${x} ${92 - h}" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity="0.65"/>
<path d="M${x + 1} ${88 - h} l-1.5 7 l3 0z" fill="#e4e8ee" opacity="0.9"/>`;
export const SPIKES_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-spk-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<linearGradient id="ic-spk-l" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9aa1ab"/><stop offset="0.5" stop-color="#4a5059"/><stop offset="1" stop-color="#23272d"/></linearGradient>
<linearGradient id="ic-spk-r" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3d434b"/><stop offset="1" stop-color="#14171b"/></linearGradient>
<linearGradient id="ic-spk-strip" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8d949e"/><stop offset="0.4" stop-color="#4f555e"/><stop offset="1" stop-color="#1f2329"/></linearGradient>
<linearGradient id="ic-spk-cap" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe066"/><stop offset="1" stop-color="#c79a14"/></linearGradient>
<clipPath id="ic-spk-capL"><rect x="6" y="88" width="16" height="22" rx="3"/></clipPath>
<clipPath id="ic-spk-capR"><rect x="106" y="88" width="16" height="22" rx="3"/></clipPath>
</defs>
<ellipse cx="64" cy="112" rx="58" ry="7" fill="#000" opacity="0.55" filter="url(#ic-spk-blur)"/>
${spike(32, 56)}${spike(62, 66)}${spike(92, 56)}
<rect x="20" y="88" width="88" height="20" rx="3" fill="url(#ic-spk-strip)" stroke="#0d1117" stroke-width="2"/>
<rect x="22" y="90" width="84" height="3" rx="1.5" fill="#fff" opacity="0.45"/>
<path d="M47 88 V108 M77 88 V108" stroke="#14171b" stroke-width="2.4"/>
<circle cx="47" cy="98" r="3.4" fill="#2a2e35" stroke="#0d1117" stroke-width="1.6"/><circle cx="77" cy="98" r="3.4" fill="#2a2e35" stroke="#0d1117" stroke-width="1.6"/>
<circle cx="30" cy="100" r="1.8" fill="#14171b"/><circle cx="98" cy="100" r="1.8" fill="#14171b"/>
<path d="M22 107 H106" stroke="#b8bcc4" stroke-width="1.8" opacity="0.7"/>
<rect x="6" y="88" width="16" height="22" rx="3" fill="url(#ic-spk-cap)"/>
<g clip-path="url(#ic-spk-capL)"><path d="M2 98 L12 88 H18 L2 104Z M8 110 L22 96 V104 L16 110Z" fill="#14110a"/><path d="M6 106 L22 90 V94 L8 110Z" fill="#14110a"/></g>
<rect x="6" y="88" width="16" height="22" rx="3" fill="none" stroke="#0d1117" stroke-width="2"/>
<rect x="106" y="88" width="16" height="22" rx="3" fill="url(#ic-spk-cap)"/>
<g clip-path="url(#ic-spk-capR)"><path d="M102 98 L112 88 H118 L102 104Z M108 110 L122 96 V104 L116 110Z" fill="#14110a"/><path d="M106 106 L122 90 V94 L108 110Z" fill="#14110a"/></g>
<rect x="106" y="88" width="16" height="22" rx="3" fill="none" stroke="#0d1117" stroke-width="2"/>
</svg>`;
