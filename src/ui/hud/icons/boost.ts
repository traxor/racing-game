/** Boost icon: rear nitro canister with a nozzle and a long blue-white exhaust flame, speed streaks and chevrons. */
export const BOOST_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-boost-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<linearGradient id="ic-boost-body" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2d6f8a"/><stop offset="0.35" stop-color="#6fd6f2"/><stop offset="1" stop-color="#1c4558"/></linearGradient>
<linearGradient id="ic-boost-flame" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffffff"/><stop offset="0.3" stop-color="#bff0ff"/><stop offset="0.7" stop-color="#3fb8ff" stop-opacity="0.8"/><stop offset="1" stop-color="#1f6bff" stop-opacity="0"/></linearGradient>
</defs>
<ellipse cx="50" cy="112" rx="38" ry="5" fill="#000" opacity="0.5" filter="url(#ic-boost-blur)"/>
<path d="M12 40 H40 M6 64 H34 M12 88 H40" stroke="#bff0ff" stroke-width="3" stroke-linecap="round" opacity="0.55"/>
<path d="M62 58 L112 46 C122 56 122 72 112 82 L62 70Z" fill="url(#ic-boost-flame)" filter="url(#ic-boost-blur)"/>
<path d="M62 60 L106 52 C112 60 112 68 106 76 L62 68Z" fill="url(#ic-boost-flame)"/>
<path d="M62 62 L92 58 C96 62 96 66 92 70 L62 66Z" fill="#fff"/>
<path d="M54 54 H64 V74 H54Z" fill="#454b52" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M60 52 L66 48 V80 L60 76Z" fill="#23272c" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<rect x="16" y="46" width="40" height="36" rx="12" fill="url(#ic-boost-body)" stroke="#0d1117" stroke-width="2.4"/>
<path d="M26 46 V82 M46 46 V82" stroke="#0d1117" stroke-width="1.8" opacity="0.6"/>
<path d="M22 54 H50" stroke="#fff" stroke-width="2" opacity="0.55"/>
<path d="M30 58 L38 64 L30 70 M38 58 L46 64 L38 70" fill="none" stroke="#0d1117" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
<rect x="24" y="82" width="24" height="6" rx="2" fill="#454b52" stroke="#0d1117" stroke-width="2"/>
</svg>`;
