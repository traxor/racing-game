// Thames Reach: central London, clockwise from Westminster Bridge along the Embankment (docs/PLAN-v31-maps.md, map 8).
// Config for scripts/city-osm.mjs (fetch | build). Map data © OpenStreetMap contributors, ODbL 1.0.
//
// Frame: real metres east / north of (lat0, lon0) -> game x / z through the strip cuts (see `cuts`) and `cityScale`.

export default {
  id: "london",
  /** Output: src/maps/<outFile>.ts, constant prefix. */
  outFile: "thamesReachData",
  prefix: "THAMES",
  lat0: 51.5055,
  lon0: -0.1105,
  /** Fetch box (south, west, north, east). */
  bbox: [51.495, -0.134, 51.516, -0.068],
  /** One uniform city scale: plan, footprints and heights (docs/PLAN-v31-maps.md, "Scale: cut the city, don't shrink it"). */
  cityScale: 0.85,
  /** Buildings within this many real metres of the route are footprints. */
  reach: 130,
  /** Terrain half size in game metres (the map's terrain.size / 2); the build clips land / footprints to it. */
  half: 1900,
  /** OSM building height when untagged: levels * LEVEL + ROOF. */
  defaultLevels: 5,
  /**
   * The lap, clockwise, as waypoints snapped to named OSM ways and joined by shortest paths over the road graph
   * (cheaper on the streets a leg names; one-way streets respected). Closed: the last routes back to the first.
   * `street` = the way name to snap to, `also` = more street names allowed on the leg that starts here.
   */
  route: [
    { name: "start", ll: [51.5076, -0.1217], street: "Victoria Embankment" },
    { name: "needle", ll: [51.5097, -0.119], street: "Victoria Embankment" },
    { name: "waterloo", ll: [51.5107, -0.1151], street: "Victoria Embankment" },
    { name: "temple", ll: [51.511, -0.1095], street: "Victoria Embankment" },
    { name: "blackfriars", ll: [51.511, -0.1072], street: "Victoria Embankment" },
    { name: "underpass", ll: [51.51101, -0.1042], street: "Blackfriars Underpass" },
    { name: "uts2", ll: [51.5098, -0.0883], street: "Upper Thames Street" },
    { name: "monument", ll: [51.5096, -0.0866], street: "Lower Thames Street" },
    { name: "lts2", ll: [51.509, -0.082], street: "Lower Thames Street", also: ["Byward Street"] },
    { name: "tbApproach", ll: [51.5087, -0.0741], street: "Tower Bridge Approach", also: ["Byward Street", "Tower Hill"] },
    { name: "towerBridge", ll: [51.5055, -0.0754], street: "Tower Bridge" },
    { name: "tbRoad", ll: [51.5037, -0.0766], street: "Tower Bridge Road" },
    { name: "tooley1", ll: [51.5035, -0.08], street: "Tooley Street" },
    { name: "tooley2", ll: [51.5046, -0.0832], street: "Tooley Street" },
    { name: "tooley3", ll: [51.5059, -0.0863], street: "Tooley Street" },
    { name: "boroughHigh", ll: [51.5052, -0.0904], street: "Borough High Street", also: ["Tooley Street", "London Bridge Street"] },
    { name: "southwark1", ll: [51.5048, -0.0925], street: "Southwark Street" },
    { name: "southwark2", ll: [51.5051, -0.0967], street: "Southwark Street" },
    { name: "southwark3", ll: [51.5064, -0.1025], street: "Southwark Street" },
    { name: "blackfriarsRoad", ll: [51.5071, -0.1043], street: "Southwark Street" },
    { name: "stamford1", ll: [51.5072, -0.1056], street: "Stamford Street" },
    { name: "stamford2", ll: [51.5066, -0.1089], street: "Stamford Street" },
    { name: "stamford3", ll: [51.5057, -0.1114], street: "Stamford Street" },
    { name: "stamford4", ll: [51.5052, -0.1129], street: "Stamford Street", also: ["Waterloo Road", "York Road", "Belvedere Road"] },
    { name: "wbr1", ll: [51.5004, -0.1153], street: "Westminster Bridge Road", also: ["Waterloo Road", "York Road", "Belvedere Road"] },
    { name: "wbr2", ll: [51.5008, -0.119], street: "Westminster Bridge Road" },
    { name: "wmBridgeE", ll: [51.5009, -0.1222], street: "Westminster Bridge" },
    { name: "wmBridgeW", ll: [51.5009, -0.1238], street: "Westminster Bridge", also: ["Bridge Street"] },
    { name: "psq1", ll: [51.5006, -0.1262], street: "Parliament Square" },
    { name: "psq2", ll: [51.5002, -0.1266], street: "Parliament Square" },
    { name: "psq3", ll: [51.5003, -0.1274], street: "Parliament Square" },
    { name: "psq4", ll: [51.5009, -0.1275], street: "Parliament Square" },
    { name: "psq5", ll: [51.501, -0.1266], street: "Parliament Square", also: ["Parliament Street"] },
    { name: "whitehall1", ll: [51.503, -0.1261], street: "Whitehall", also: ["Parliament Street"] },
    { name: "whitehall2", ll: [51.505, -0.1265], street: "Whitehall" },
    { name: "whitehall3", ll: [51.5069, -0.1274], street: "Whitehall" },
    { name: "nav1", ll: [51.5073, -0.1267], street: "Northumberland Avenue" },
    { name: "nav2", ll: [51.5067, -0.1234], street: "Northumberland Avenue" },
    { name: "nav3", ll: [51.5065, -0.1226], street: "Northumberland Avenue", also: ["Victoria Embankment"] },
  ],
  /**
   * Alternative roads between two main waypoints (MapDefinition.branches, plan WP4b): emitted as control points + from / to.
   * The first and last waypoint are `{ ref }` = a main waypoint's node.
   */
  branches: [
    {
      id: "blackfriarsB",
      route: [
        { ref: "blackfriars" },
        { name: "b1", ll: [51.5119, -0.099], street: "Queen Victoria Street" },
        { name: "b2", ll: [51.5133, -0.0982], street: "St Paul's Churchyard" },
        { name: "b3", ll: [51.5129, -0.0966], street: "Cannon Street" },
        { name: "b4", ll: [51.5123, -0.0934], street: "Cannon Street" },
        { name: "b5", ll: [51.5114, -0.0893], street: "Cannon Street" },
        { ref: "uts2" },
      ],
    },
    {
      id: "towerDetour",
      route: [
        { ref: "monument" },
        { name: "d1", ll: [51.5083, -0.0875], street: "London Bridge" },
        { name: "d2", ll: [51.5063, -0.0883], street: "London Bridge" },
        { ref: "boroughHigh" },
      ],
    },
  ],
  /** Ways whose one-way tag is ignored: the Blackfriars Underpass and the Upper Thames Street tunnel (the main route runs
   *  through the covered road in both OSM directions; the eastbound traffic of the real junction goes over the top). */
  ignoreOneway: (t) => t.name === "Blackfriars Underpass" || t.name === "Trafalgar Square" || (t.tunnel === "yes" && t.name === "Upper Thames Street"),
  cell: 4,
  /** Regions of the lap (real x at the river line) searched by `cutopt` for the widest free cut. */
  cutRegions: [[-200, 260], [230, 680], [920, 1410], [1730, 2180]],
  maxBankJog: 35,
  maxRouteJog: 28,
  /**
   * Strips of the real city removed (docs/PLAN-v31-maps.md, "cut the city, don't shrink it"): each is a band `width` real
   * metres wide across the bearing `normalDeg`, centred on `center`. They sit in the gaps between landmarks, bridges and
   * junctions (`node scripts/city-osm.mjs london cutscan <normalDeg> <half width>` lists the free gaps).
   */
  cuts: [
    { name: "waterloo", center: [51.5055, -0.111611], normalDeg: 66, width: 160 },
    { name: "blackfriars", center: [51.5055, -0.105451], normalDeg: 90, width: 200 },
    { name: "southwark", center: [51.5055, -0.096017], normalDeg: 105, width: 320 },
    { name: "tooley", center: [51.5055, -0.081145], normalDeg: 111, width: 120 },
  ],
  /**
   * Landmarks fitted to the OSM outline (`ref`) or fixed (`at` + `hwd` half width across / half depth along, real metres).
   * `front` = the side the facade faces (the model's local -Z). `realHeight` = the real top, metres (unit checks).
   */
  landmarks: [
    { kind: "palaceOfWestminster", tier: "hero", ref: "relation/1567699", front: "E", realHeight: 98.5 },
    {
      kind: "towerBridge",
      tier: "hero",
      at: [51.5055, -0.0754],
      half: [17, 122],
      alongDeg: 0,
      front: "N",
      hwd: [19, 122],
      passage: 9,
      passageRoad: ["towerBridge", "tbRoad"],
      passageCentre: true,
      realHeight: 65,
    },
    { kind: "londonEye", tier: "secondary", ref: "way/204068874", front: "E", hwd: [66, 14], realHeight: 135 },
    { kind: "nelsonsColumn", tier: "secondary", ref: "way/150920358", front: "S", realHeight: 51.6 },
    { kind: "westminsterAbbey", tier: "secondary", ref: "way/364313092", front: "W", realHeight: 69 },
    { kind: "stPauls", tier: "secondary", ref: "way/369161987", front: "W", realHeight: 111 },
    { kind: "monument", tier: "secondary", at: [51.5101, -0.086], half: [7, 7], alongDeg: 0, front: "N", hwd: [3.6, 3.6], realHeight: 61.6 },
    { kind: "countyHall", tier: "secondary", ref: "relation/1789966", front: "E", realHeight: 45 },
    { kind: "nationalGallery", tier: "secondary", ref: "way/4372002", front: "S", realHeight: 40 },
    { kind: "tateModern", tier: "secondary", ref: "way/24642569", front: "N", realHeight: 99 },
    { kind: "shard", tier: "secondary", ref: "way/31110737", front: "N", realHeight: 310 },
    { kind: "somersetHouse", tier: "secondary", at: [51.511, -0.1187], half: [1, 1], alongDeg: 0, frontDeg: 180, hwd: [67, 57], realHeight: 35 },
    { kind: "cleopatrasNeedle", tier: "secondary", at: [51.5085, -0.1204], half: [1, 1], alongDeg: 0, frontDeg: 180, hwd: [3, 5.5], realHeight: 21 },
    { kind: "hmsBelfast", tier: "secondary", at: [51.5067, -0.0836], half: [1, 1], alongDeg: 0, frontDeg: 90, hwd: [10, 94], realHeight: 50 },
    { kind: "towerOfLondon", tier: "secondary", at: [51.5088, -0.0757], half: [1, 1], alongDeg: 0, frontDeg: 180, hwd: [66, 52], realHeight: 38 },
    { kind: "horseGuards", tier: "secondary", at: [51.5047, -0.1274], half: [1, 1], alongDeg: 0, frontDeg: 90, hwd: [31, 10], realHeight: 31 },
    { kind: "admiraltyArch", tier: "secondary", at: [51.5064, -0.13], half: [1, 1], alongDeg: 0, frontDeg: 0, hwd: [61, 15], realHeight: 23 },
    { kind: "millenniumBridge", tier: "secondary", at: [51.5097, -0.0987], half: [1, 1], alongDeg: 0, frontDeg: 0, hwd: [4, 163], realHeight: 9 },
    { kind: "cenotaph", tier: "secondary", at: [51.5035, -0.1258], half: [1, 1], alongDeg: 0, frontDeg: 180, hwd: [2.4, 4.2], realHeight: 11 },
  ],
  /** Silhouettes beyond the playable area at their real bearings from the reference waypoints (least squares). */
  skyline: [
    { kind: "gherkin", ll: [51.5145, -0.0803], refs: ["monument", "tbApproach"], half: [28, 28], realHeight: 180 },
    { kind: "walkieTalkie", ll: [51.5113, -0.0836], refs: ["monument", "tbApproach"], half: [20, 29], realHeight: 160 },
    { kind: "cheesegrater", ll: [51.513, -0.0803], refs: ["monument", "tbApproach"], half: [16, 27], realHeight: 225 },
    { kind: "btTower", ll: [51.5215, -0.1388], refs: ["needle", "monument"], half: [13, 13], realHeight: 192 },
  ],
  tunnels: [],
  notTunnel: ["Tower Bridge"],
  bridgeNames: ["Westminster Bridge", "Tower Bridge", "London Bridge"],
  water: {
    relations: [28934],
    ways: [72225272],
    /** The Thames east of London Bridge has no OSM polygon: banks from the bridge ends (OSM roads) to the fetch box edge. */
    polys: [
      [
        [51.509, -0.0872], [51.5083, -0.082], [51.5073, -0.078], [51.5068, -0.0745], [51.506, -0.07], [51.5047, -0.0675],
        [51.502, -0.0675], [51.5033, -0.072], [51.5042, -0.0762], [51.505, -0.079], [51.5057, -0.084], [51.5063, -0.0884],
      ],
    ],
    probes: [[51.5009, -0.1230]],
    extendToEdge: true,
  },
  /** Raw OSM names of the landmarks to fetch (the build picks the biggest building-like element of each name). */
  landmarkNames: [
    "Palace of Westminster",
    "Tower Bridge",
    "St Paul's Cathedral",
    "National Gallery",
    "Nelson's Column",
    "Westminster Abbey",
    "London Eye",
    "County Hall",
    "Somerset House",
    "Cleopatra's Needle",
    "Monument to the Great Fire of London",
    "The Monument",
    "Tower of London",
    "HMS Belfast",
    "Horse Guards",
    "Admiralty Arch",
    "Tate Modern",
    "Millennium Bridge",
    "The Shard",
    "Shard London Bridge",
  ],
};
