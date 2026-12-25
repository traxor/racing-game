// Release notes: the main menu's "What's new" dialog (MenuUi.releaseNotesScreen). Pure data, one entry per day, newest first.
//
// NOTE FOR AGENTS: every PR updates this file (CLAUDE.md, Working rules). Add what a player would notice to the entry of the
// day the PR is made (a new entry at the top on a new day) and set that entry's `version` to the PR's package.json version. A PR
// with nothing a player would notice adds no line and only sets the newest entry's `version`. `unit: release notes` fails while
// the newest entry's `version` is not package.json's.
//
// `gameplay` = what changes how a race plays (rules, cars, items, bots); `other` = what is new to see or use (menus, HUD,
// looks, settings, performance); `fixes` = something that was broken and now works. Write for players: no version numbers in
// the text, no file names, no internals, no CI / tooling, no small details.

export interface ReleaseNote {
  /** The day, YYYY-MM-DD: one entry per day. */
  readonly date: string;
  /** The newest version the day's notes cover (semver, as in package.json). Not shown; it ties the notes to the build. */
  readonly version: string;
  /** Changes to how a race plays. */
  readonly gameplay?: readonly string[];
  /** Everything else worth knowing: menus, HUD, looks, settings, performance. */
  readonly other?: readonly string[];
  /** Bug fixes a player would notice. */
  readonly fixes?: readonly string[];
}

export const RELEASE_NOTES: readonly ReleaseNote[] = [
  {
    date: "2026-12-24",
    version: "0.62.7",
    fixes: [
      "A phone or tab that still had the game open during an update gets the new version by itself instead of failing to load.",
      "A car that rolls over after a landing no longer sinks through the road and falls out of the world.",
      "Iron Gorge: running wide along the edge of the map ends at the wall instead of in a bottomless drop.",
      "The Seeker and the Tail-gunner no longer blow up right after the launch on the low parts of Pinewood Ridge and Sunset Canyon.",
      "Homing missiles hit a car right in front of or behind you instead of flying through it.",
      "Battle arena: the Skyhammer goes for the leader, or the nearest car while nobody leads, instead of nearly always for you.",
      "On the results, Enter and the A button start the next race instead of opening the garage, and a key you still hold from the race does nothing.",
      "Restarting or quitting after you cross the line keeps your record and your cash, and leaving a Grand Prix keeps the points of a race you finished.",
    ],
  },
  {
    date: "2026-12-23",
    version: "0.62.4",
    fixes: ["Grand Prix menu: the text sits on dark panels, so it is readable on every background."],
  },
  {
    date: "2026-12-22",
    version: "0.62.1",
    gameplay: [
      "Bots defend against the Skyhammer: they use Flares or Smoke when it is aimed at them, and the best bots steer clear of where it lands on someone else.",
      "A Grand Prix always has opponents: with bots set to none, the cup uses five.",
      "Online, the next race no longer starts by itself when nobody touched the controls in the last one.",
    ],
    other: [
      "A new race display: slimmer, slanted and without panels, so you see more of the road. Your place and lap are at the top left, your weapons sit next to the map at the bottom left, and the speed has rev bars.",
      "New weapon icons, coloured by what they do: orange attacks, blue protects, yellow is a trap, purple is speed. Each weapon shows its name, and a pickup tells you what it does the first few times.",
      "Health and damage are in one place under your weapons: the bar turns yellow, then red, and a small car shows which parts are hit. It says health instead of HP everywhere.",
      "The wrecks list at the top right is easier to read and calls you YOU.",
    ],
    fixes: [
      "Landing a jump no longer stops the car dead, or throws it sideways, on a clear road as if it had hit an invisible wall.",
      "Battle arena: a match could freeze when a bot waited too long at the crane. Bots also get away from an obstacle they are stuck on, and stay inside the safe zone.",
      "Flares now also stop the Hornet rockets that have not left the launcher yet, and a blast no longer pushes a car that is protected after a respawn.",
      "A race that cannot be loaded says so and can be tried again, and a short network drop no longer leaves plain stand-in graphics until you reload.",
      "Online: the cars behind the results no longer jump back and freeze.",
      "Changing graphics settings during a night race keeps the street lights on.",
      "Restarting a race on a long map starts the sector times from zero, and the music leaves its final-lap mix.",
      "Sound: engines no longer go silent after a wreck, a wrecked car's Gatling stops, canals and fountains are heard all round the track, and alarms stop while the game is paused.",
      "Last standing: a car that is out reads ELIMINATED instead of a respawn countdown.",
    ],
  },
  {
    date: "2026-12-21",
    version: "0.61.4",
    fixes: [
      "Menus fit and scroll on small phone screens: the Grand Prix picker shows each cup's Start button at once, the upgrade shop has room for its parts and prices, and the results show your points and cash before the lap list.",
      "Battle arena on a phone: the END RACE button no longer covers the race clock, the zone warning and the kill feed stay clear of the touch buttons, the spectator bar is larger, and a long rules line in the pause menu scrolls.",
      "Restarting a race pays cash again when you finish it, and restarting a battle arena match starts a fresh one instead of ending at once.",
      "Play again on a finished Grand Prix keeps that cup's Upgrades or Stock choice.",
      "Last standing: when the last cars go out at the same moment it is a draw, a match you end early says so instead of naming a last car standing, and a match without bots ends when you run out of lives.",
      "The Upgrades button on the results opens the car you just raced, and no longer takes you out of an online lobby.",
      "Tablets: the speed readout no longer sits under the touch buttons.",
      "Train, crane and rockfall warnings no longer show over the results or the pause menu.",
    ],
  },
  {
    date: "2026-12-20",
    version: "0.61.1",
    gameplay: [
      "Last standing now ends: after a minute and a half a safe zone closes in on the middle of the Scrapyard (a countdown, a red ring on the minimap and a warning while you are outside). Cars outside it lose health, so the last cars meet instead of hiding. Bots stay inside it.",
      "Arena matches are more aggressive: hits and crashes cost more health, item boxes give more weapons that hurt and fewer you cannot use in a fight, and bots shoot more. Expect the first KO within about 20 seconds.",
      "New mode, Battle Arena: Single Player has a Mode row with Last standing (a few lives each, last car standing wins) and KO race (most KOs before the clock runs out). Fight bots in the walled Scrapyard with weapons, item boxes and repair kits, and no laps. Offline only for now.",
      "Grand Prix: race four maps back to back against the same bots for points. Pick a cup under Grand Prix in the main menu: Rookie, City, Hazard or Endurance. Every finish scores, plus bonus points for knock-outs, the most damage and the fastest lap. Your car is locked for the whole cup, the cup is saved after each race, and a podium, a best-score record and cash for the cup wait at the end.",
      "Wrecked cars respawn after 2 seconds again, and the wreck replay is gone.",
      "Grand Prix: choose Upgrades On or Stock when you pick a cup. It is fixed for that cup, and stock cups keep their own best scores.",
    ],
    other: [
      "The arena zone has sounds: a warning when it is about to close in, a horn when it starts to shrink, and a pulsing alarm while you are outside it.",
      "Races now pay cash: finishing, your place, damage dealt and wrecks all earn money. The results screen has a new Cash panel with what you earned and your balance.",
      "Upgrades: spend your cash in the garage on four parts per car (tyres, engine, nitro, suspension, three stages each) and race with them. Bots get upgrades too, scaled to their difficulty. Single player race setup has an Upgrades On / Stock option.",
      "Gamepad vibration: with a controller in Chrome or Edge you feel hits, crashes, landings, wrecks, blasts, rough road, the Gatling, boost and incoming missiles. Set it to Off, Low or High in Settings > Controls; changing it plays a short test.",
      "Sort the track list in race setup and the online lobby by difficulty or length. Click the active sort again to flip it between ascending and descending. The game remembers your choice.",
    ],
    fixes: [
      "Watching a bot in a battle arena no longer shows a lap count: the bar shows its place, lives and KOs.",
      "Bots no longer race across the scenery at full speed to rejoin the road.",
    ],
  },
  {
    date: "2026-12-19",
    version: "0.51.0",
    gameplay: [
      "Four new cars: Hauler (pickup, off-road and tough), Torque (muscle car, quickest off the line, widest powerslide, weak brakes), Interceptor (pursuit sedan, second-fastest, no weak spot) and Courier (panel van, the most HP, slow to accelerate).",
      "Every car has a perk. Striker +20% boost fuel, Bulwark 80 HP Rear guard, Wasp +1 Flares and Smoke, Lance 3 s spawn protection, Hauler +1 Oil, Spikes, Mine and Barrier.",
      "Torque gets a push out of a clean powerslide, Interceptor +25 HP for every car it wrecks, Courier +30% Gatling rounds and a 7-missile Hornet.",
      "A race with bots now ends when every racer is done, bots included. After you finish you watch the bots still racing (up to 150 s).",
      "Once only bots are left you can end the race: Enter, pad A, END RACE on touch, or End race in the pause menu (online: the host). Bots still racing are placed by their progress.",
      "The next race starts by itself on the next map after 10 s. Offline you can pick Next race, Stay, Restart or Back to Menu; online the lobby counts down and the host can cancel.",
    ],
    other: [
      "This list: what changed, day by day, from the What's new button under the logo.",
      "Customize each car class: paint finish (gloss, metallic, pearl, matte, satin), a second colour, liveries (stripes, checker, camo, hex, a roundel with a race number), rim colour and window tint. Looks only: no effect on the car. Customize opens from race setup and the online lobby.",
      "30 driver avatars to pick from on your row of the field. They show in the field, the scoreboard and the results; bots show their own names and faces.",
      "Rebind every keyboard action in Settings > Controls, with a main key and an alternative each, and Reset to defaults. Button prompts and the tutorial show the keys you picked.",
      "The round minimap, and the map on one-lap grand maps, show how much of the race is done along their edge: lap marks, your car as a dot and the distance left (\u201c9.4 KM LEFT\u201d).",
    ],
    fixes: [
      "Show FPS now counts the frames the game really draws. Before, it showed the screen's refresh rate (120 on a 120 Hz screen even at 30 fps).",
      "Phones: the picture is no longer stretched after starting in portrait and turning the phone.",
      "Online: WAITING FOR PLAYERS\u2026 while others are still loading, instead of a 3 that never moves.",
    ],
  },
  {
    date: "2026-12-18",
    version: "0.45.1",
    other: [
      "A kill feed at the top right: who wrecked whom and with which weapon, or what got them (train, aircraft, rockfall, water, ice, a fall). Lines with you stay longer, framed in red.",
    ],
    fixes: ["The camera no longer stutters when the game runs at 40 or 30 fps on a fast screen."],
  },
  {
    date: "2026-12-17",
    version: "0.44.0",
    gameplay: [
      "Rule change: the next checkpoint counts from either direction. Missed one? Turn round and drive back through it. The finish line too, once the lap's other checkpoints are passed.",
      "Seeker, Tail-gunner and Hornet missiles light a booster and speed up, so they catch faster cars. Their range is unchanged.",
      "Skyhammer: blast radius 10 \u2192 18 m, cars thrown higher, more splash damage. A direct hit still costs 45 HP.",
      "Bots get out of jams at Barriers and parked cars much sooner.",
    ],
    other: [
      "The next checkpoint is a big globe on the road: cyan, yellow at the finish line, red when missed. The missed-checkpoint warning shows at once, with an arrow and the distance back.",
      "Much less work per frame on every map: the game runs faster and smoother.",
      "New setting Graphics > Steady frame rate (on): holds an even frame rate when the full rate cannot be held.",
      "Explosions light up their surroundings, and far-away ones sound far away.",
      "Tutorial: every objective shows its live progress, the braking step asks you to lose half your speed, and it runs much lighter.",
      "Thames Reach: a rainbow in the rain.",
    ],
    fixes: [
      "Wrecked cars are no longer missile targets and take no item boxes.",
      "A car wrecked on the run-up to a jump respawns at the start of the run-up, so it can reach jump speed again.",
      "Bots take the Tower Bridge jump at full speed, get back on the road after being thrown off it, and no longer fire a harpoon on the way to a jump.",
      "No more ground poking through roads, and road lines meet cleanly at forks.",
      "Thames Reach: no more grey screen on the left fork.",
    ],
  },
  {
    date: "2026-12-16",
    version: "0.40.0",
    gameplay: [
      "Bots drive round parked cars, wrecks, containers and boulders instead of stopping behind them.",
      "They change lane before a crane closes theirs, and slow down for a flooding road.",
    ],
    other: [
      "Cars crumple where they are hit: dents, hanging and missing panels, scraped paint, cracked glass and broken lamps. A wreck throws panels and wheels. Looks only; Graphics > Car damage sets it (off, low, high).",
      "Garage, race setup and lobby show your car in a 3D garage room.",
      "Detailed weapon models on the cars and on the road: you can count the rounds left. A new Gatling muzzle flash.",
      "Container Port can be raced online.",
    ],
    fixes: ["Picking another map in the menu no longer stutters."],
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
