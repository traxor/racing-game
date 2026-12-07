/** Gatling icon: six-barrel rotary cannon on a short turret mount, feed chute, heat glow at the muzzles. */
const barrels = [38, 47, 56, 65, 74]
  .map((y, i) => {
    const dark = i === 0 || i === 4;
    return `<rect x="66" y="${y}" width="50" height="8" rx="3" fill="url(#ic-gat-${dark ? "barrel-d" : "barrel"})" stroke="#0d1117" stroke-width="1.8"/>
<rect x="68" y="${y + 1.2}" width="46" height="2" rx="1" fill="#fff" opacity="${dark ? 0.2 : 0.45}"/>`;
  })
  .join("\n");
const muzzles = [38, 47, 56, 65, 74]
  .map(
    (y) =>
      `<ellipse cx="116" cy="${y + 4}" rx="3.2" ry="4" fill="#1a1612" stroke="#0d1117" stroke-width="1.5"/><circle cx="116" cy="${y + 4}" r="2.4" fill="#ff8a1e" opacity="0.9"/>`,
  )
  .join("\n");
export const GATLING_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
<defs>
<filter id="ic-gat-blur" x="-30%" y="-150%" width="160%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
<filter id="ic-gat-glow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="3.5"/></filter>
<linearGradient id="ic-gat-barrel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8d949d"/><stop offset="0.5" stop-color="#4d535b"/><stop offset="1" stop-color="#22262b"/></linearGradient>
<linearGradient id="ic-gat-barrel-d" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5d636b"/><stop offset="1" stop-color="#1b1e22"/></linearGradient>
<linearGradient id="ic-gat-recv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7b828b"/><stop offset="0.3" stop-color="#4e545c"/><stop offset="1" stop-color="#20242a"/></linearGradient>
<linearGradient id="ic-gat-ring" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#cfd5dc"/><stop offset="0.4" stop-color="#7d848d"/><stop offset="1" stop-color="#363b42"/></linearGradient>
<linearGradient id="ic-gat-mount" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#5a6068"/><stop offset="1" stop-color="#25292e"/></linearGradient>
<linearGradient id="ic-gat-heat" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff7a10" stop-opacity="0"/><stop offset="1" stop-color="#ff8a1e" stop-opacity="0.85"/></linearGradient>
<radialGradient id="ic-gat-flare" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ffd890"/><stop offset="0.5" stop-color="#ff8a2a" stop-opacity="0.7"/><stop offset="1" stop-color="#ff5a10" stop-opacity="0"/></radialGradient>
</defs>
<ellipse cx="62" cy="118" rx="50" ry="4.5" fill="#000" opacity="0.5" filter="url(#ic-gat-blur)"/>
<path d="M36 84 L32 106 L22 112 H76 L66 106 L62 84Z" fill="url(#ic-gat-mount)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<rect x="22" y="108" width="54" height="8" rx="2" fill="url(#ic-gat-recv)" stroke="#0d1117" stroke-width="2"/>
<circle cx="29" cy="112" r="1.8" fill="#15181c"/><circle cx="69" cy="112" r="1.8" fill="#15181c"/>
<path d="M24 52 L10 30 L10 14 L26 14 L28 34 L40 52Z" fill="url(#ic-gat-recv)" stroke="#0d1117" stroke-width="2" stroke-linejoin="round"/>
<path d="M15 18 V30" stroke="#fff" stroke-width="1.8" opacity="0.35"/>
<g fill="#d9a441" stroke="#0d1117" stroke-width="1.2"><rect x="15" y="20" width="9" height="4" rx="1"/><rect x="17" y="27" width="9" height="4" rx="1"/><rect x="21" y="35" width="9" height="4" rx="1"/></g>
${barrels}
<rect x="20" y="40" width="48" height="46" rx="5" fill="url(#ic-gat-recv)" stroke="#0d1117" stroke-width="2"/>
<rect x="24" y="43" width="40" height="4" rx="2" fill="#fff" opacity="0.4"/>
<path d="M20 64 H68" stroke="#14171b" stroke-width="1.8"/>
<rect x="30" y="52" width="14" height="6" rx="1" fill="#14171b"/><rect x="30" y="70" width="14" height="6" rx="1" fill="#14171b"/>
<circle cx="26" cy="46" r="1.8" fill="#16191d"/><circle cx="62" cy="46" r="1.8" fill="#16191d"/><circle cx="26" cy="80" r="1.8" fill="#16191d"/><circle cx="62" cy="80" r="1.8" fill="#16191d"/>
<path d="M22 84 H66" stroke="#ff9a3a" stroke-width="2" opacity="0.7"/>
<rect x="64" y="34" width="8" height="52" rx="3" fill="url(#ic-gat-ring)" stroke="#0d1117" stroke-width="2"/>
<rect x="92" y="32" width="10" height="56" rx="4" fill="url(#ic-gat-ring)" stroke="#0d1117" stroke-width="2"/>
<rect x="94" y="35" width="2.6" height="48" rx="1.3" fill="#fff" opacity="0.55"/>
<rect x="88" y="36" width="28" height="48" fill="url(#ic-gat-heat)"/>
<circle cx="118" cy="61" r="18" fill="url(#ic-gat-flare)" filter="url(#ic-gat-glow)"/>
${muzzles}
</svg>`;
