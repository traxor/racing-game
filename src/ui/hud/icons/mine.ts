/** Mine icon: low disc mine, ribbed casing, central pressure plate, hazard rim, red arming LED (group #ic-mine-led). */
let ribs = "";
for (let i = 0; i < 16; i++) {
  const a = (i / 16) * Math.PI * 2;
  const x1 = 64 + Math.cos(a) * 17;
  const y1 = 58 + Math.sin(a) * 6.5;
  const x2 = 64 + Math.cos(a) * 38;
  const y2 = 58 + Math.sin(a) * 14;
  ribs += `M${x1.toFixed(1)} ${y1.toFixed(1)} L${x2.toFixed(1)} ${y2.toFixed(1)} `;
}
let hazard = "";
for (let i = 0; i < 10; i++) {
  const x = 14 + i * 10.5;
  hazard += `<path d="M${x} 62 L${x + 6} 62 L${x + 6 + 3} 90 L${x + 3} 90Z" fill="#15120a"/>`;
}
export const MINE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-mine-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3.2"/></filter>
<filter id="ic-mine-glowf" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="3"/></filter>
<linearGradient id="ic-mine-top" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7d8470"/><stop offset="0.5" stop-color="#4c5243"/><stop offset="1" stop-color="#252a20"/></linearGradient>
<linearGradient id="ic-mine-side" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffe066"/><stop offset="0.4" stop-color="#d4a81c"/><stop offset="1" stop-color="#6b520b"/></linearGradient>
<linearGradient id="ic-mine-plate" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b6bcc4"/><stop offset="1" stop-color="#4a5058"/></linearGradient>
<radialGradient id="ic-mine-led-g" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ff7a68"/><stop offset="0.4" stop-color="#ff3a2a" stop-opacity="0.7"/><stop offset="1" stop-color="#ff2a1a" stop-opacity="0"/></radialGradient>
<clipPath id="ic-mine-sideclip"><path d="M12 62 V82 C12 100 116 100 116 82 V62 C116 80 12 80 12 62Z"/></clipPath>
</defs>
<ellipse cx="64" cy="102" rx="54" ry="10" fill="#000" opacity="0.55" filter="url(#ic-mine-blur)"/>
<path d="M12 62 V82 C12 100 116 100 116 82 V62 C116 80 12 80 12 62Z" fill="url(#ic-mine-side)"/>
<g clip-path="url(#ic-mine-sideclip)">${hazard}<rect x="12" y="60" width="104" height="5" fill="#000" opacity="0.15"/><rect x="12" y="84" width="104" height="18" fill="#000" opacity="0.25"/></g>
<path d="M12 62 V82 C12 100 116 100 116 82 V62" fill="none" stroke="#0d1117" stroke-width="2.2" stroke-linejoin="round"/>
<ellipse cx="64" cy="62" rx="52" ry="22" fill="url(#ic-mine-top)" stroke="#0d1117" stroke-width="2.2"/>
<ellipse cx="64" cy="61" rx="48" ry="19.5" fill="none" stroke="#fff" stroke-width="1.8" opacity="0.28"/>
<ellipse cx="64" cy="58" rx="40" ry="15" fill="#2e3328" stroke="#0d1117" stroke-width="1.8"/>
<path d="${ribs}" stroke="#12150f" stroke-width="2.4" opacity="0.8"/>
<path d="${ribs}" stroke="#aab198" stroke-width="1.2" opacity="0.25" transform="translate(-1 -1)"/>
<ellipse cx="64" cy="58" rx="18" ry="7.5" fill="#12150f" stroke="#0d1117" stroke-width="1.8"/>
<ellipse cx="64" cy="55.5" rx="16" ry="6.4" fill="url(#ic-mine-plate)" stroke="#0d1117" stroke-width="1.8"/>
<ellipse cx="59" cy="53.5" rx="7" ry="2" fill="#fff" opacity="0.7"/>
<circle cx="52" cy="56" r="1.4" fill="#2a2e34"/><circle cx="76" cy="56" r="1.4" fill="#2a2e34"/>
<g stroke="#0d1117" stroke-width="1.6" fill="#2a2e34"><circle cx="30" cy="62" r="2.2"/><circle cx="98" cy="62" r="2.2"/><circle cx="64" cy="75" r="2.2"/></g>
<g id="ic-mine-led">
<circle cx="88" cy="51" r="15" fill="url(#ic-mine-led-g)" filter="url(#ic-mine-glowf)"/>
<circle cx="88" cy="51" r="5" fill="#2a0f0c" stroke="#0d1117" stroke-width="1.6"/>
<circle cx="88" cy="51" r="3.2" fill="#ff4a3a"/>
<circle cx="87" cy="50" r="1.1" fill="#fff"/>
</g>
<path d="M18 52 C30 38 56 36 70 38" stroke="#ff4a3a" stroke-width="1.8" fill="none" opacity="0.55"/>
</svg>`;
