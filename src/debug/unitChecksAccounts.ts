// Unit suites: accounts (docs/PLAN-v42-accounts.md): what follows a player, replaying unsent changes, the save transfer. The sync
// itself runs against the real service in `npm run accounts:check`.
import {
  applyEvent,
  changedSettings,
  cleanSave,
  hasProgress,
  maxCupAward,
  maxRaceAward,
  mergeSettings,
  parseEvent,
  settingsFromSave,
  syncedSettings,
  withChanges,
} from "../accounts/saveModel";
import type { SaveEvent } from "../accounts/saveModel";
import { DEFAULT_SETTINGS } from "../app/AppState";
import { addToOutbox, outboxSize, readOutbox, readSave, removeSent } from "../app/localSave";
import { writeOnlinePrefs, readNickname } from "../app/onlinePrefs";
import { awardCash, readProgress } from "../app/Progress";
import { memoryStore, readRecords, writeRecords } from "../app/Records";
import { MAX_TRANSFER, OLD_HOST, applyTransfer, movedTo, readTransfer, transferLink } from "../app/saveTransfer";
import { SETTING_SCOPE, deviceSettings, settingKeys } from "../app/settingScope";
import { SETTINGS_STORAGE_KEY, parseSettings } from "../app/Settings";
import { TUNING } from "../config/tuning";
import { saveSummary, signInErrorText } from "../ui/menu/accountView";
import { formatCash } from "../ui/menu/cashPanel";
import { classDefaultLook } from "../vehicle/carLook";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const PLAY = "https://play.example.com";
const pay = (id: string, amount: number): SaveEvent => ({
  kind: "award",
  id,
  lines: [{ id: "finish", label: "Finish", amount }],
});

function settingScope(r: UnitRecorder): void {
  r.eq(
    "every setting is synced, device-only or explained",
    Object.keys(DEFAULT_SETTINGS)
      .filter((k) => !(k in SETTING_SCOPE))
      .join(),
    "",
  );
  const look = { ...classDefaultLook("wasp"), number: 42 };
  const mine = parseSettings(
    JSON.stringify({
      ...DEFAULT_SETTINGS,
      graphicsPreset: "ultra",
      frameCap: 30,
      carClass: "wasp",
      carLooks: { wasp: look },
      keyBindings: { lookBack: ["KeyV"] },
      botCount: 2,
      avatar: "p07",
    }),
  );
  const sent = syncedSettings(mine);
  r.ok("device-only fields are not in what is sent", !settingKeys("device").some((k) => k in sent));
  r.ok("looks are sent per class", "carLooks.wasp" in sent && !("carLooks" in sent));
  const other = parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, graphicsPreset: "low" }));
  const there = settingsFromSave({ settings: sent, profile: { nickname: "A", avatar: "p07" } }, other);
  r.eq("the same settings on another device", JSON.stringify(syncedSettings(there)), JSON.stringify(sent));
  r.eq("with its own graphics", JSON.stringify(deviceSettings(there)), JSON.stringify(deviceSettings(other)));
  r.eq("the avatar comes from the profile", there.avatar, "p07");
  r.eq("the plain look mirrors the class", JSON.stringify(there.carLook), JSON.stringify(there.carLooks.wasp));
  const after = { ...mine, botCount: 4, graphicsPreset: "low" as const };
  r.eq("only changed synced fields are sent", JSON.stringify(changedSettings(mine, after)), '{"botCount":4}');
  const merged = mergeSettings(
    { tutorialDone: true, tutorialSeenVersion: 4 },
    { tutorialSeenVersion: 2, tutorialDone: false },
  );
  r.ok("the tutorial never goes back", merged.tutorialDone === true && merged.tutorialSeenVersion === 4);
}

function saveRules(r: UnitRecorder): void {
  r.eq("the most a race pays follows the tuning", maxRaceAward(), 5040);
  r.eq("the most a cup pays follows the tuning", maxCupAward(), 3120);
  const cost = TUNING.cash.stageCost[0]!;
  const base = cleanSave({ progress: { cash: cost, lifetime: 9000, races: 3 } });
  const buy = (id: string): SaveEvent => ({ kind: "buy", id, carClass: "wasp", part: "engine", toStage: 1 });
  const seen = withChanges(base, {
    events: [pay("race:x:1", 100), buy("buy:1"), buy("buy:2")],
    settings: { botCount: 1 },
  });
  r.eq("unsent earnings stay, a double purchase does not", seen.progress.cash, 100);
  r.eq("the stage is bought once", seen.progress.tunes.wasp?.engine, 1);
  r.ok("the save underneath is untouched", base.progress.cash === cost && !("botCount" in base.settings));
  const refused = applyEvent(cleanSave({}), buy("buy:3"));
  r.ok("no cash, no part", !refused.ok && refused.reason === "cash");
  r.ok("an unknown event is nothing", parseEvent({ kind: "gift", id: "race:x:1", lines: [] }) === null);
  r.ok("an empty save has no progress", !hasProgress(cleanSave(null)) && hasProgress(base));
  r.ok("the summary names the cash", saveSummary(base) === `${formatCash(cost)} cash`, saveSummary(base));
  r.ok("a sign-in error is in plain words", !signInErrorText("account_already_linked_to_different_user").includes("_"));
}

function outbox(r: UnitRecorder): void {
  const store = memoryStore();
  addToOutbox(store, { events: [pay("race:x:1", 5)], settings: { botCount: 1, showFps: true } });
  const sent = readOutbox(store);
  addToOutbox(store, { events: [pay("race:x:2", 6)], settings: { botCount: 3 }, cupRun: null });
  removeSent(store, sent);
  const left = readOutbox(store);
  r.eq("only the confirmed event leaves", left.events?.map((e) => e.id).join(), "race:x:2");
  r.eq("a setting changed meanwhile stays", JSON.stringify(left.settings), '{"botCount":3}');
  r.ok("so does an abandoned cup", left.cupRun === null);
  r.eq("three things wait", outboxSize(store), 3);
  store.setItem("racing-game.outbox", "{damaged");
  r.eq("a damaged outbox is empty", outboxSize(store), 0);
}

function transfer(r: UnitRecorder): void {
  const old = memoryStore();
  old.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, graphicsPreset: "low", avatar: "p09" }));
  awardCash(old, "race:x:1", [{ id: "finish", label: "Finish", amount: 777 }]);
  writeRecords(old, { "pinewood-ridge:3": { bestTotal: 90, bestLap: 29 } });
  writeOnlinePrefs(old, { name: "Zoë", url: "wss://old.example" });
  const link = transferLink(old, PLAY) ?? "";
  r.ok("the save is behind the #", link.startsWith(`${PLAY}/#transfer=`) && new URL(link).search === "");
  const t = readTransfer(new URL(link).hash);
  const here = memoryStore();
  if (t.kind === "save") applyTransfer(t.save, here);
  r.eq("round trip", JSON.stringify(readSave(here)), JSON.stringify(readSave(old)));
  r.eq("the graphics come along", parseSettings(here.getItem(SETTINGS_STORAGE_KEY)).graphicsPreset, "low");
  r.ok("a name with an accent", readNickname(here) === "Zoë" && !here.getItem("racing-game.online")?.includes("wss"));
  r.eq("receipts stay behind", readProgress(here).receipts.length, 0);

  r.eq("no transfer in a plain address", readTransfer("#race").kind, "none");
  for (const [what, hash] of [
    ["cut off", new URL(link).hash.slice(0, 60)],
    ["not base64", "#transfer=%%%"],
    ["empty", "#transfer="],
    ["nothing in it", `#transfer=${btoa("{}")}`],
    ["too long", `#transfer=${"A".repeat(MAX_TRANSFER + 1)}`],
  ] as const)
    r.eq(`unreadable: ${what}`, readTransfer(hash).kind, "unreadable");
  const evil = btoa(
    JSON.stringify({
      "racing-game.progress": '{"version":1,"cash":-5,"lifetime":1e99,"tunes":{"wasp":{"engine":99}}}',
    }),
  );
  const e = readTransfer(`#transfer=${evil}`);
  const p = e.kind === "save" ? readProgress(e.save) : null;
  r.ok(
    "made-up numbers go through the game's checks",
    p?.cash === 0 && p.lifetime === 0 && p.tunes.wasp?.engine === 3,
    JSON.stringify(p),
  );
  const huge = memoryStore();
  writeRecords(
    huge,
    Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`map-${i}:3`, { bestTotal: 90, bestLap: 30 }])),
  );
  r.ok(
    "a save too big for a link",
    Object.keys(readRecords(huge)).length === 2000 && transferLink(huge, PLAY) === null,
  );

  r.eq("the old address moves", movedTo(OLD_HOST, PLAY), PLAY);
  r.eq("its previews do not", movedTo(`fix.${OLD_HOST}`, PLAY), null);
  r.eq("nor does the new address", movedTo("play.example.com", PLAY), null);
  r.eq("without a target nothing moves", movedTo(OLD_HOST, undefined), null);
  r.eq("only to an https site", movedTo(OLD_HOST, "http://play.example.com"), null);
}

export function accountSuites(): UnitSuite[] {
  return [
    { name: "unit: account settings", run: settingScope },
    { name: "unit: account save rules", run: saveRules },
    { name: "unit: account outbox", run: outbox },
    { name: "unit: save transfer", run: transfer },
  ];
}
