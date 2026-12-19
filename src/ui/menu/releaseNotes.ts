// Release notes: the main menu's "What's new" dialog (MenuUi.releaseNotesScreen). Pure data, newest first.
//
// One entry per version a player would notice; patch versions with nothing a player would care about are left out.
// `gameplay` = what changes how a race plays (rules, cars, items, bots); `other` = what is new to see or use (menus, HUD,
// looks, settings); `fixes` = something that was broken and now works. Write for players: no file names, no internals, no
// small fixes. A PR that bumps the minor version adds an entry here (`unit: release notes` checks the order and the shape).

export interface ReleaseNote {
  /** Semver, as in package.json. */
  readonly version: string;
  /** Release day, YYYY-MM-DD. */
  readonly date: string;
  /** A few words: the headline of the release. */
  readonly title: string;
  /** Changes to how a race plays. */
  readonly gameplay?: readonly string[];
  /** Everything else worth knowing: menus, HUD, looks, settings, performance. */
  readonly other?: readonly string[];
  /** Bug fixes a player would notice. */
  readonly fixes?: readonly string[];
}

export const RELEASE_NOTES: readonly ReleaseNote[] = [
  {
    version: "0.51.0",
    date: "2026-12-19",
    title: "What's new",
    other: ["This list: the changes of every version, from the What's new button under the logo."],
    fixes: [
      "Show FPS now counts the frames the game really draws. Before, it showed the screen's refresh rate (120 on a 120 Hz screen even at 30 fps).",
    ],
  },
  {
    version: "0.50.0",
    date: "2026-12-19",
    title: "Race progress on the minimap",
    other: [
      "The round minimap, and the map on one-lap grand maps, show how much of the race is done along their edge: lap marks, your car as a dot and the distance left (\u201c9.4 KM LEFT\u201d).",
    ],
    fixes: ["Phones: the picture is no longer stretched after starting in portrait and turning the phone."],
  },
  {
    version: "0.49.0",
    date: "2026-12-19",
    title: "Keyboard remapping",
    other: [
      "Rebind every keyboard action in Settings > Controls, with a main key and an alternative each, and Reset to defaults.",
      "Button prompts and the tutorial show the keys you picked.",
    ],
  },
  {
    version: "0.48.0",
    date: "2026-12-19",
    title: "Race end and the next race",
    gameplay: [
      "A race with bots now ends when every racer is done, bots included. After you finish you watch the bots still racing (up to 150 s).",
      "Once only bots are left you can end the race: Enter, pad A, END RACE on touch, or End race in the pause menu (online: the host). Bots still racing are placed by their progress.",
      "The next race starts by itself on the next map after 10 s. Offline you can pick Next race, Stay, Restart or Back to Menu; online the lobby counts down and the host can cancel.",
    ],
    fixes: ["Online: WAITING FOR PLAYERS\u2026 while others are still loading, instead of a 3 that never moves."],
  },
  {
    version: "0.47.0",
    date: "2026-12-19",
    title: "Car looks and avatars",
    other: [
      "Customize each car class: paint finish (gloss, metallic, pearl, matte, satin), a second colour, liveries (stripes, checker, camo, hex, a roundel with a race number), rim colour and window tint. Looks only: no effect on the car.",
      "Customize opens from race setup and the online lobby.",
      "30 driver avatars to pick from on your row of the field. They show in the field, the scoreboard and the results; bots show their own names and faces.",
    ],
  },
  {
    version: "0.46.0",
    date: "2026-12-19",
    title: "Eight cars, each with a perk",
    gameplay: [
      "Four new cars: Hauler (pickup, off-road and tough), Torque (muscle car, quickest off the line, widest powerslide, weak brakes), Interceptor (pursuit sedan, second-fastest, no weak spot) and Courier (panel van, the most HP, slow to accelerate).",
      "Every car has a perk. Striker +20% boost fuel, Bulwark 80 HP Rear guard, Wasp +1 Flares and Smoke, Lance 3 s spawn protection, Hauler +1 Oil, Spikes, Mine and Barrier.",
      "Torque gets a push out of a clean powerslide, Interceptor +25 HP for every car it wrecks, Courier +30% Gatling rounds and a 7-missile Hornet.",
    ],
  },
  {
    version: "0.45.1",
    date: "2026-12-18",
    title: "Smoother at low frame rates",
    fixes: ["The camera no longer stutters when the game runs at 40 or 30 fps on a fast screen."],
  },
  {
    version: "0.45.0",
    date: "2026-12-18",
    title: "Kill feed",
    other: [
      "A kill feed at the top right: who wrecked whom and with which weapon, or what got them (train, aircraft, rockfall, water, ice, a fall). Lines with you stay longer, framed in red.",
    ],
  },
  {
    version: "0.44.0",
    date: "2026-12-17",
    title: "Steady frame rate",
    other: [
      "Much less work per frame on every map: the game runs faster and smoother.",
      "New setting Graphics > Steady frame rate (on): holds an even frame rate when the full rate cannot be held.",
      "Thames Reach: a rainbow in the rain.",
    ],
    fixes: [
      "A car wrecked on the run-up to a jump respawns at the start of the run-up, so it can reach jump speed again.",
      "Bots no longer fire a harpoon on the way to a jump (both cars fell into the gap).",
      "No more ground poking through roads, and road lines meet cleanly at forks.",
      "Thames Reach: no more grey screen on the left fork.",
    ],
  },
  {
    version: "0.43.0",
    date: "2026-12-17",
    title: "Checkpoint globes",
    gameplay: [
      "Rule change: the next checkpoint counts from either direction. Missed one? Turn round and drive back through it. The finish line too, once the lap's other checkpoints are passed.",
    ],
    other: [
      "The next checkpoint is a big globe on the road: cyan, yellow at the finish line, red when missed.",
      "The missed-checkpoint warning shows at once, with an arrow and the distance back.",
    ],
  },
  {
    version: "0.42.0",
    date: "2026-12-17",
    title: "Missile boosters",
    gameplay: [
      "Seeker, Tail-gunner and Hornet missiles light a booster and speed up, so they catch faster cars. Their range is unchanged.",
      "Skyhammer: blast radius 10 \u2192 18 m, cars thrown higher, more splash damage. A direct hit still costs 45 HP.",
      "Bots get out of jams at Barriers and parked cars much sooner.",
    ],
    other: ["Explosions light up their surroundings, and far-away ones sound far away."],
  },
  {
    version: "0.41.0",
    date: "2026-12-17",
    title: "A clearer tutorial",
    other: [
      "Tutorial: every objective shows its live progress, the braking step asks you to lose half your speed, and it runs much lighter.",
    ],
  },
  {
    version: "0.40.1",
    date: "2026-12-17",
    title: "Fixes",
    fixes: [
      "Wrecked cars are no longer missile targets and take no item boxes.",
      "Bots take the Tower Bridge jump at full speed, and get back on the road after being thrown off it.",
    ],
  },
  {
    version: "0.40.0",
    date: "2026-12-16",
    title: "Visible car damage",
    other: [
      "Cars crumple where they are hit: dents, hanging and missing panels, scraped paint, cracked glass and broken lamps. A wreck throws panels and wheels. Looks only.",
      "New setting Graphics > Car damage (off, low, high).",
    ],
  },
  {
    version: "0.39.0",
    date: "2026-12-16",
    title: "Garage room and weapon models",
    other: [
      "Garage, race setup and lobby show your car in a 3D garage room.",
      "Detailed weapon models on the cars and on the road: you can count the rounds left. A new Gatling muzzle flash.",
      "Container Port can be raced online.",
    ],
    fixes: ["Picking another map in the menu no longer stutters."],
  },
  {
    version: "0.37.0",
    date: "2026-12-16",
    title: "Smarter bots",
    gameplay: [
      "Bots drive round parked cars, wrecks, containers and boulders instead of stopping behind them.",
      "They change lane before a crane closes theirs, and slow down for a flooding road.",
    ],
  },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-19" -> "19 Dec 2026" (no Date: the same in every time zone). */
export function formatNoteDate(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : date;
}

/** Semver compare (major.minor.patch, no pre-release): < 0 when a is older. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
