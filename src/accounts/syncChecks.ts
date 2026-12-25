/// <reference types="node" />
// The game's own sync (app/accountSync.ts) against the real service: devices are stand-in storages (part of accounts:check).
import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { AccountSync } from "../app/accountSync";
import { DEFAULT_SETTINGS } from "../app/AppState";
import { readSave } from "../app/localSave";
import { activeAccount, enableAccounts, guestStore, playerStore, useDeviceStore } from "../app/playerStore";
import type { DeviceStore } from "../app/playerStore";
import { awardCash, buyStage, readProgress } from "../app/Progress";
import { loadSettings, saveSettings } from "../app/Settings";
import type { CarClassId } from "../vehicle/CarClass";
import { TUNING } from "../config/tuning";
import { createAccountsServer } from "./httpServer";
import { loadSave } from "./playerData";

type Check = (name: string, ok: boolean, detail?: unknown) => void;

const PLAY = "http://localhost:5173";
const COST = TUNING.cash.stageCost;

/** One browser on one machine. Its methods do what App.ts does. */
class Device {
  user = "";
  online = true;
  /** The service does the work, but its answer never arrives. */
  loseAnswer = false;
  saves = 0;
  readonly data = new Map<string, string>();
  private readonly store: DeviceStore = {
    getItem: (k) => this.data.get(k) ?? null,
    setItem: (k, v) => void this.data.set(k, v),
    removeItem: (k) => void this.data.delete(k),
  };
  sync: AccountSync;

  constructor(private readonly url: string) {
    this.sync = this.start();
  }

  /** A page load. */
  start(): AccountSync {
    this.sync?.dispose();
    return (this.sync = new AccountSync({
      url: this.url,
      home: `${PLAY}/`,
      onSave: () => void this.saves++,
      fetch: async (input, init) => {
        if (!this.online) throw new TypeError("offline");
        const headers = { ...(init?.headers as object), origin: PLAY, cookie: `user=${this.user}` };
        const r = await fetch(input, { ...init, headers });
        if (this.loseAnswer) throw new TypeError("connection lost");
        return r;
      },
    }));
  }

  /** The checks share one process, so one device is "in hand" at a time. */
  use<T>(fn: () => T): T {
    useDeviceStore(this.store);
    return fn();
  }
  go = (): Promise<void> => this.use(() => this.sync.sync());

  race(key: string, amount: number): void {
    this.use(() => {
      const r = awardCash(playerStore(), key, [{ id: "finish", label: "Finish", amount }]);
      this.sync.event({ kind: "award", id: key, lines: r.lines });
    });
  }
  buy(id: string, cls: CarClassId): void {
    this.use(() => {
      const b = buyStage(playerStore(), cls, "engine");
      if (b.ok) this.sync.event({ kind: "buy", id: `buy:${id}`, carClass: cls, part: "engine", toStage: b.stage });
    });
  }
  set(patch: Partial<typeof DEFAULT_SETTINGS>): void {
    this.use(() => {
      const before = loadSettings();
      const after = { ...before, ...patch };
      saveSettings(after);
      this.sync.settings(before, after);
    });
  }
  get cash(): number {
    return this.use(() => readProgress(playerStore()).cash);
  }
}

export async function syncChecks(check: Check, freshDb: () => DatabaseSync): Promise<void> {
  const db = freshDb();
  for (const id of ["ann", "bob", "cy"]) db.exec(`INSERT INTO user VALUES ('${id}')`);
  const server = createAccountsServer({
    db,
    auth: {
      handle: (req, res) => {
        res.end("{}");
        return Promise.resolve(void req);
      },
      userOf: (req) => Promise.resolve(/^user=(\w+)$/.exec(req.headers.cookie ?? "")?.[1] ?? null),
    },
    playOrigin: PLAY,
    providers: ["google"],
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const devices: Device[] = [];
  const device = (): Device => {
    const d = new Device(url);
    devices.push(d);
    return d;
  };
  enableAccounts(true);
  try {
    // a guest with progress signs in to a new account
    const pc = device();
    pc.race("race:x:1", 5000);
    pc.set({ graphicsPreset: "low", showFps: true });
    await pc.go();
    check("sync: a guest stays a guest", pc.sync.phase === "signedOut" && pc.use(activeAccount) === null);
    pc.user = "ann";
    await pc.go();
    check("sync: asks before moving a guest save", pc.sync.phase === "choose" && pc.use(activeAccount) === null);
    check("sync: and shows what would move", pc.sync.offer?.progress.cash === 5000);
    pc.race("race:x:2", 40);
    check("sync: yes moves it as it is then", (await pc.use(() => pc.sync.answerOffer(true))) && pc.cash === 5040);
    check("sync: then the account's save is in use", pc.use(activeAccount) === "ann" && pc.saves === 1);
    check("sync: the guest save is kept", pc.use(() => readSave(guestStore()).progress.cash) === 5040);

    // a second device, with its own graphics
    const phone = device();
    phone.set({ graphicsPreset: "medium" });
    phone.user = "ann";
    await phone.go();
    const seen = phone.use(() => loadSettings());
    check("sync: another device sees the cash", phone.cash === 5040 && phone.sync.phase === "signedIn");
    check(
      "sync: settings follow, graphics stay",
      seen.showFps && seen.graphicsPreset === "medium" && pc.use(() => loadSettings()).graphicsPreset === "low",
    );
    pc.set({ carClass: "wasp", graphicsPreset: "ultra" });
    phone.set({ botCount: 2 });
    await pc.go();
    await phone.go();
    await pc.go();
    const both = pc.use(() => loadSettings());
    check("sync: changes to different fields both stay", both.carClass === "wasp" && both.botCount === 2);
    check(
      "sync: device-only settings are never sent",
      !Object.keys(loadSave(db, "ann").settings).some((k) => /graphics|touch|renderer|frame|gpu/i.test(k)),
    );

    // both offline, both buy the same part
    pc.online = phone.online = false;
    pc.buy("pc1", "wasp");
    phone.buy("ph1", "wasp");
    phone.race("race:y:1", 100);
    await phone.go();
    check("offline: play goes on", phone.cash === 5040 - COST[0]! + 100 && phone.sync.phase === "offline");
    phone.start(); // the page is closed and opened again
    check("offline: a reload keeps the unsent changes", phone.use(() => phone.sync.unsent) === 2);
    pc.online = phone.online = true;
    await pc.go();
    await phone.go();
    check("sync: the same stage bought twice is paid once", phone.cash === 5040 - COST[0]! + 100, phone.cash);
    check("sync: and says which purchase was undone", phone.sync.undone.length === 1 && pc.sync.undone.length === 0);
    check("sync: nothing left to send", phone.use(() => phone.sync.unsent) === 0);

    // the answer gets lost: the same events are sent again
    phone.race("race:y:2", 60);
    phone.loseAnswer = true;
    await phone.go();
    const waiting = phone.use(() => phone.sync.unsent);
    phone.loseAnswer = false;
    await phone.go();
    check("sync: a lost answer pays once", waiting === 1 && phone.cash === loadSave(db, "ann").progress.cash);
    check("sync: and it did pay", phone.cash === 5040 - COST[0]! + 160, phone.cash);

    // the session ends
    phone.user = "";
    phone.race("race:y:3", 10);
    await phone.go();
    check("expired: keeps the account's save", phone.sync.phase === "expired" && phone.use(activeAccount) === "ann");
    phone.user = "ann";
    await phone.go();
    check("expired: sends after signing in again", loadSave(db, "ann").progress.cash === phone.cash);

    // someone else on the same browser
    phone.race("race:y:4", 7);
    phone.user = "bob"; // another tab signed in as Bob
    const annHas = loadSave(db, "ann").progress.cash;
    await phone.go();
    check("two players: nothing goes to the wrong account", loadSave(db, "bob").progress.cash === 0);
    await phone.go();
    check("two players: then Bob's own save is in use", phone.use(activeAccount) === "bob" && phone.cash === 0);
    phone.user = "ann";
    await phone.go();
    await phone.go();
    check("two players: Ann's unsent race was kept", loadSave(db, "ann").progress.cash === annHas + 7);

    await phone.use(() => phone.sync.signOut());
    check(
      "sign out: back to the guest, no copy left",
      phone.use(activeAccount) === null && ![...phone.data.keys()].some((k) => k.includes("account.ann")),
      [...phone.data.keys()],
    );

    // a guest save moves only once
    pc.user = "cy";
    await pc.go();
    check("import: a moved guest save is not offered again", pc.sync.phase === "signedIn" && pc.cash === 0);
    const none = device();
    none.race("race:z:1", 900);
    none.set({ botCount: 6 });
    none.user = "bob"; // has an account save already (empty, but opened)
    await none.go();
    check("import: an account in use wins, the guest save stays", none.cash === 0 && none.sync.phase === "signedIn");
  } finally {
    for (const d of devices) d.sync.dispose();
    enableAccounts(false);
    useDeviceStore(null);
    server.closeAllConnections();
    server.close();
    db.close();
  }
}
