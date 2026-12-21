/* global document, getComputedStyle, window */ // used inside page.evaluate (browser context)
// UI screenshot + layout-assertion harness (docs/PLAN-v30-ui.md, "Checks").
// npm run ui-shots [-- --only lobby-host-8,setup-offline --size 1280x720,844x390 --url http://localhost:5173 --headed]
// Needs a dev server (npm run dev). Writes ui-shots/<fixture>/<size>.png and ui-shots/report.md; exit 1 on any failure.
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

// ---- selectors: one table, tolerant (a missing one is reported, never a crash)
// scroll proof: the last thing of each cut-off screen must be reachable with real touch drags (selector of that last item)
const PROOF = {
  "cup-picker": ".cup-card:last-child .cup-card-foot .btn",
  "cup-continue": ".cup-card:last-child .cup-card-foot .btn",
  "cup-standings": ".results-side > :last-child",
  "cup-podium": ".results-side > :last-child",
  "results-cash": '[data-panel="cash"] > :last-child',
  "results-arena": '[data-panel="cash"] > :last-child',
  "garage-upgrades": ".upgrade-row:last-child .upgrade-buy",
  "setup-offline": ".rs-race .rs-set-row:last-child",
  "setup-arena": ".rs-race .rs-set-row:last-child",
};
const SEL = {
  boot: "#boot-splash:not(.boot-splash--gone)",
  screen: ".menu-root main.screen.rs",
  start: '[data-fid="start"], [data-fid="spectate"]',
  wait: ".rs-wait",
  racePanel: ".rs-race",
  selRow: ".rs-row--sel",
  back: '[data-fid="back"], [data-fid="leave"]',
  tabs: ".rs-tabs",
  playerRows: ".rs-prow",
  chatPanel: ".rs-chat-panel, .rs-chat", // the chat element itself; placement is read from its parent
  chatParents: { panel: ".rs-chat-slot", drawer: ".rs-drawer", tab: ".rs-chat-pane" },
  chatToggle: '[data-fid="chat-toggle"]',
  root: ".menu-root",
};
const CHAT_FIXTURES = new Set(["lobby-host", "lobby-host-8", "lobby-guest", "lobby-racing", "chat-busy"]);

const FIXTURES = [
  "setup-offline",
  "setup-offline-tutorialcard",
  "lobby-host",
  "lobby-host-8",
  "lobby-guest",
  "lobby-racing",
  "maps-20",
  "chat-busy",
  "chat-unsupported",
  "results-cash",
  "results-arena",
  "garage-upgrades",
  "cup-standings",
  "cup-picker",
  "cup-podium",
  "cup-continue",
  "setup-arena",
  "setup-koRace",
  "scoreboard-arena", // harness only: the in-race Tab board over the setup screen's backdrop (Lives / Deaths columns, 8 racers)
];
// [w, h, dsf, touch, mobile]
const SIZES = [
  [1280, 720],
  [1366, 768],
  [1440, 900],
  [1920, 1080],
  [2560, 1440],
  [1920, 1080, 2],
  [3440, 1440],
  [1024, 768],
  [1366, 600],
  [1280, 600],
  [1366, 650],
  [1180, 820, 1, true, false],
  [1024, 768, 1, true, false],
  [932, 430, 1, true, true],
  [844, 390, 1, true, true],
  [740, 360, 1, true, true],
  [667, 375, 1, true, true],
].map(([w, h, dsf = 1, touch = false, mobile = false]) => ({
  w,
  h,
  dsf,
  touch,
  mobile,
  name: `${w}x${h}${dsf > 1 ? `@${dsf}x` : ""}${touch ? "-touch" : ""}`,
}));

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : null;
};
const base = (opt("url") ?? "http://localhost:5173").replace(/\/$/, "");
const onlyF = opt("only")?.split(",");
const onlyS = opt("size")?.split(",");
const headed = args.includes("--headed");
const outDir = path.resolve(opt("out") ?? "ui-shots");
const fixtures = FIXTURES.filter((f) => !onlyF || onlyF.includes(f));
const sizes = SIZES.filter((s) => !onlyS || onlyS.some((o) => o === s.name || o === `${s.w}x${s.h}`));
if (!fixtures.length || !sizes.length) {
  console.error("nothing to run (check --only / --size)");
  process.exit(2);
}

try {
  await fetch(base, { signal: AbortSignal.timeout(5000) });
} catch {
  console.error(`dev server not reachable at ${base}: start it with "npm run dev" or pass --url`);
  process.exit(2);
}

// runs in the page: returns { failures: string[], info: string[] }
function inspect({ SEL, fixture, tier, hasChat }) {
  const failures = [],
    info = [];
  const vw = window.innerWidth,
    vh = window.innerHeight;
  const se = document.scrollingElement;
  if (se.scrollHeight > vh + 1) failures.push(`document scrolls vertically (${se.scrollHeight} > ${vh})`);
  if (se.scrollWidth > vw + 1) failures.push(`document scrolls horizontally (${se.scrollWidth} > ${vw})`);
  if (fixture === "scoreboard-arena") {
    const sb = document.querySelector(".scoreboard:not([hidden])");
    if (!sb) return { failures: ["selector missing: .scoreboard"], info };
    const r = sb.getBoundingClientRect();
    info.push(`board ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.right)},${Math.round(r.bottom)}`);
    if (r.left < -0.5 || r.right > vw + 0.5) failures.push("scoreboard outside the window width");
    if (r.top < -0.5 || r.bottom > vh + 0.5) failures.push("scoreboard outside the window height");
    if (sb.scrollHeight > sb.clientHeight + 1)
      failures.push(`scoreboard clipped (${sb.scrollHeight} > ${sb.clientHeight})`);
    const panel = sb.querySelector(".scoreboard-panel");
    if (panel && panel.scrollWidth > panel.clientWidth + 1) failures.push("scoreboard wider than its panel");
    return { failures, info };
  }
  if (fixture.startsWith("results")) {
    // the results screen with the side column: the panel, the Cash panel and the buttons all in view, no horizontal overflow
    const panel = document.querySelector(".panel--results");
    if (!panel) return { failures: [...failures, "selector missing: .panel--results"], info };
    const pr = panel.getBoundingClientRect();
    if (pr.left < -0.5 || pr.right > vw + 0.5)
      failures.push(
        `results panel outside the viewport width (${Math.round(pr.left)}..${Math.round(pr.right)} in ${vw})`,
      );
    const cash = document.querySelector('[data-panel="cash"]');
    if (!cash) failures.push("selector missing: cash panel");
    else {
      const total = cash.querySelector(".cash-total-value");
      info.push(`cash total ${total?.textContent}`);
      if (!/^\+\d/.test(total?.textContent ?? "")) failures.push("cash total is not a +N amount");
      if (cash.querySelectorAll(".cash-line").length < 1) failures.push("cash panel has no lines");
      // reachable: inside the panel's scroll area (a short window scrolls the panel, not the page)
      const cr = cash.getBoundingClientRect();
      if (cr.width < 1 || cr.height < 1) failures.push("cash panel is empty");
      if (cr.right > vw + 0.5) failures.push("cash panel past the right edge");
    }
    if (!document.querySelector(".row-actions button")) failures.push("no result buttons");
    if (panel.scrollWidth > panel.clientWidth + 1)
      failures.push(`results panel overflows horizontally (${panel.scrollWidth}>${panel.clientWidth})`);
    return { failures, info };
  }
  if (
    fixture.startsWith("cup-picker") ||
    fixture === "cup-continue" ||
    fixture.startsWith("cup-podium") ||
    fixture.startsWith("cup-standings") ||
    fixture.startsWith("prompt")
  ) {
    // generic: every visible button is either in the window or inside a panel that can be scrolled to it; nothing sticks out sideways
    const root = document.querySelector(".screen, .panel--results") ?? document.body;
    const scrollable = (el) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p);
        if ((o.overflowY === "auto" || o.overflowY === "scroll") && p.scrollHeight > p.clientHeight + 1) return p;
      }
      return null;
    };
    for (const b of root.querySelectorAll("button, [data-fid]")) {
      const cs = getComputedStyle(b);
      if (cs.display === "none" || cs.visibility === "hidden" || b.closest("[hidden]")) continue;
      const r = b.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const label = `${b.tagName.toLowerCase()}[${b.dataset.fid ?? b.textContent.trim().slice(0, 20)}]`;
      if (r.left < -0.5 || r.right > vw + 0.5) failures.push(`${label}: outside the window width`);
      const sc = scrollable(b);
      if (r.top < -0.5 || r.bottom > vh + 0.5) {
        if (!sc) failures.push(`${label}: below / above the window and nothing scrolls to it`);
      } else if (sc) {
        const pr = sc.getBoundingClientRect();
        if (r.bottom > pr.bottom + 0.5 || r.top < pr.top - 0.5) info.push(`${label} reachable by scrolling`);
      }
      if (r.height < 28 && cs.pointerEvents !== "none") info.push(`${label} small (${Math.round(r.height)} px)`);
    }
    const prim = root.querySelectorAll(".btn--primary, .big-btn--primary");
    if (!prim.length && fixture !== "cup-standings") info.push("no primary button");
    for (const el of root.querySelectorAll("*")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || el.closest("[hidden]")) continue;
      if (
        el.scrollWidth > el.clientWidth + 1 &&
        el.clientWidth > 0 &&
        (cs.overflowX === "hidden" || cs.overflowX === "clip") &&
        cs.textOverflow !== "ellipsis"
      )
        failures.push(`horizontal clip: ${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`);
    }
    info.push(
      `scroll: ${
        [...root.querySelectorAll("*")]
          .filter((e) => {
            const o = getComputedStyle(e).overflowY;
            return (o === "auto" || o === "scroll") && e.scrollHeight > e.clientHeight + 1;
          })
          .map((e) => String(e.className).split(" ")[0])
          .join(",") || "none"
      }`,
    );
    return { failures, info };
  }
  if (fixture.startsWith("garage")) {
    // the garage on the Upgrades tab: four rows, the wallet, a buy button each, all in the window; the stat panel shows ghost marks
    const g = document.querySelector(".garage-upgrades");
    if (!g) return { failures: [...failures, "selector missing: .garage-upgrades"], info };
    const rows = g.querySelectorAll(".upgrade-row");
    if (rows.length !== 4) failures.push(`expected 4 upgrade rows, got ${rows.length}`);
    info.push(`wallet ${g.querySelector("[data-wallet]")?.textContent}`);
    const list = g.closest(".garage-side");
    const lr = list?.getBoundingClientRect();
    if (lr && (lr.left < -0.5 || lr.right > vw + 0.5)) failures.push("upgrades panel outside the viewport width");
    if (!document.querySelector(".garage-bar-ghost")) failures.push("no ghost marks on the stat bars");
    return { failures, info };
  }
  const screen = document.querySelector(SEL.screen);
  if (!screen) return { failures: [...failures, "selector missing: setup screen"], info };
  const compact = screen.dataset.compact === "1";
  info.push(compact ? "compact" : "full");
  const inView = (el, label) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return failures.push(`${label}: not visible (empty box)`);
    if (r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5)
      failures.push(
        `${label}: outside viewport (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.right)},${Math.round(r.bottom)} in ${vw}x${vh})`,
      );
    const t = document.elementFromPoint(
      Math.min(vw - 1, Math.max(0, r.left + r.width / 2)),
      Math.min(vh - 1, Math.max(0, r.top + r.height / 2)),
    );
    if (!t || !(el === t || el.contains(t) || t.contains(el)))
      failures.push(`${label}: covered by <${t?.tagName?.toLowerCase()}.${String(t?.className).slice(0, 40)}>`);
  };
  const need = (sel, label, optional) => {
    const el = document.querySelector(sel);
    if (!el) {
      if (!optional) failures.push(`selector missing: ${label} (${sel})`);
      return null;
    }
    inView(el, label);
    return el;
  };
  // start / ready / spectate button or the wait note
  const startEl =
    [...document.querySelectorAll(`${SEL.start}, [data-fid="step-next"]`)].find(
      (e) => e.getBoundingClientRect().width > 0,
    ) ?? document.querySelector(SEL.wait);
  if (!startEl) failures.push(`selector missing: start button or wait note`);
  else inView(startEl, "start/wait");
  need(SEL.back, "back/leave");
  if (compact) {
    need(SEL.tabs, "tab bar");
    const sel = document.querySelector(SEL.selRow);
    if (sel) {
      const r = sel.getBoundingClientRect();
      if (r.width > 0) inView(sel, "selected track row");
    }
  } else {
    need(SEL.racePanel, "race settings panel");
    need(SEL.selRow, "selected track row");
  }
  // (c) horizontal overflow inside the menu
  const bad = new Set();
  for (const el of screen.querySelectorAll("*")) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
      const clips = cs.overflowX === "hidden" || cs.overflowX === "clip";
      const scrolls = cs.overflowX === "auto" || cs.overflowX === "scroll";
      if (scrolls || (clips && cs.textOverflow !== "ellipsis")) {
        if (el.closest("[hidden]") || el.closest(".rs-cols[data-tab] > :not(:first-child)[hidden]")) continue;
        bad.add(
          `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""} (${el.scrollWidth}>${el.clientWidth}, ${scrolls ? "scrolls" : "clipped"})`,
        );
      }
    }
  }
  for (const b of [...bad].slice(0, 6)) failures.push(`horizontal overflow: ${b}`);
  // (d) all 8 player rows visible, heights >= 720
  if (fixture === "lobby-host-8" && !compact && vh >= 720) {
    const rows = [...document.querySelectorAll(SEL.playerRows)].filter((r) => r.getBoundingClientRect().width > 0);
    info.push(`${rows.length} player rows`);
    if (rows.length < 8) failures.push(`expected 8 player rows, found ${rows.length}`);
    rows.forEach((r, i) => {
      const b = r.getBoundingClientRect();
      if (b.top < 0 || b.bottom > vh + 0.5) failures.push(`player row ${i + 1} outside viewport`);
      else {
        // clipped by an ancestor scroll container?
        for (let p = r.parentElement; p && p !== document.body; p = p.parentElement) {
          const pr = p.getBoundingClientRect();
          const o = getComputedStyle(p);
          if (o.overflowY !== "visible" && (b.bottom > pr.bottom + 0.5 || b.top < pr.top - 0.5)) {
            failures.push(`player row ${i + 1} clipped by ${p.className}`);
            break;
          }
        }
      }
    });
  }
  // (e) chat placement
  const chatEl = document.querySelector(SEL.chatPanel);
  if (hasChat) {
    if (!chatEl) failures.push(`selector missing: chat panel (${SEL.chatPanel})`);
    else {
      const where = Object.entries(SEL.chatParents).find(([, s]) => chatEl.closest(s))?.[0] ?? "unknown";
      info.push(`chat=${where}`);
      if (tier === "desktop" && where !== "panel") failures.push(`chat is "${where}", expected "panel" at this size`);
    }
  } else if (chatEl) info.push("chat present");
  return { failures, info };
}

fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  headless: !headed,
  args: [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--enable-webgl",
    "--autoplay-policy=no-user-gesture-required",
  ],
});
const results = []; // { fixture, size, failures[], info[], errors[], ms }
for (const fixture of fixtures) {
  let ctx = null,
    page = null,
    errors = [];
  const open = async (s) => {
    ctx = await browser.newContext({
      viewport: { width: s.w, height: s.h },
      deviceScaleFactor: s.dsf,
      hasTouch: s.touch,
      isMobile: s.mobile,
    });
    page = await ctx.newPage();
    errors = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text().slice(0, 200));
    });
    page.on("pageerror", (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
    await page.goto(
      `${base}/?debug&mute&engine=webgl&uifixture=${fixture === "scoreboard-arena" ? "setup-offline" : fixture}${s.touch ? "&touch=1" : "&touch=0"}`,
      {
        waitUntil: "domcontentloaded",
      },
    );
    await page.waitForSelector(
      fixture.startsWith("results") || fixture === "cup-standings" || fixture === "cup-podium"
        ? ".panel--results"
        : fixture.startsWith("garage")
          ? ".garage-upgrades"
          : fixture.startsWith("cup")
            ? ".screen--cups"
            : SEL.screen,
      { timeout: 90000 },
    );
    await page
      .waitForFunction((b) => !document.querySelector(b), SEL.boot, { timeout: 150000 })
      .catch(() => {
        errors.push("boot splash still shown after 150 s");
      });
  };
  for (const s of sizes) {
    const t0 = Date.now();
    const rec = { fixture, size: s.name, failures: [], info: [], errors: [], ms: 0 };
    try {
      // a fresh context per fixture; touch / mobile / dsf differ per size, so reopen when those change
      if (!ctx || ctx.__key !== `${s.dsf}${s.touch}${s.mobile}${s.touch ? s.name : ""}`) {
        await ctx?.close();
        await open(s);
        ctx.__key = `${s.dsf}${s.touch}${s.mobile}${s.touch ? s.name : ""}`;
      } else await page.setViewportSize({ width: s.w, height: s.h });
      if (fixture === "scoreboard-arena" && !(await page.$(".scoreboard:not([hidden])"))) {
        await page.evaluate(async () => {
          const { Scoreboard } = await import("/src/ui/hud/Scoreboard.ts");
          const names = ["You", "Kestrel", "Vega", "Marek", "Juno", "Rook", "Bot 6", "Bot 7"];
          const rows = names.map((n, i) => ({
            key: `k${i}`,
            racer: i,
            pos: i + 1,
            name: n,
            avatar: `p0${i + 1}`,
            color: "#ff5a2b",
            lap: i === 0 ? "●●●" : i < 4 ? "●●○" : "OUT",
            finished: false,
            best: String(i % 3),
            dealt: 300 - i * 30,
            ko: 5 - (i >> 1),
            you: i === 0,
            view: false,
            wrecked: i === 5,
            ping: null,
            arenaMode: "lastStanding",
          }));
          const b = new Scoreboard(() => rows);
          window.__sb = b;
          document.querySelector(".menu-root").style.display = "none";
          b.setOpen(true);
        });
      }
      if (await page.$(SEL.boot)) rec.failures.push("boot splash still shown (backdrop not loaded)");
      await page.waitForTimeout(600); // re-tier + fonts settle
      const r = await page.evaluate(inspect, {
        SEL,
        fixture,
        hasChat: CHAT_FIXTURES.has(fixture),
        tier: s.w >= 1280 && s.h >= 720 && !s.touch ? "desktop" : "other",
      });
      rec.failures = r.failures;
      rec.info = r.info;
      const probeScroll = async (tag) => {
        // a real touch drag on every scroll area that has more to show must move it (overflow / touch-action / preventDefault)
        const areas = await page.evaluate(() => {
          const out = [];
          for (const old of document.querySelectorAll("[data-scroll-probe]")) old.removeAttribute("data-scroll-probe");
          for (const e of document.querySelectorAll(".menu-root *")) {
            const cs = getComputedStyle(e);
            if (!(cs.overflowY === "auto" || cs.overflowY === "scroll") || e.scrollHeight <= e.clientHeight + 4)
              continue;
            if (e.closest("[hidden]")) continue;
            const r = e.getBoundingClientRect();
            if (r.width < 20 || r.height < 20 || r.bottom < 0 || r.top > window.innerHeight) continue;
            e.setAttribute("data-scroll-probe", String(out.length));
            const top = Math.max(r.top, 0),
              bot = Math.min(r.bottom, window.innerHeight);
            out.push({
              i: out.length,
              name: String(e.className).split(" ")[0] || e.tagName,
              x: r.left + r.width / 2,
              y: Math.min(window.innerHeight - 2, (top + bot) / 2 + Math.min(20, (bot - top) / 4)),
            });
          }
          return out.slice(0, 6);
        });
        const cdp = await ctx.newCDPSession(page);
        for (const a of areas) {
          const before = await page.evaluate(
            (i) => document.querySelector(`[data-scroll-probe="${i}"]`).scrollTop,
            a.i,
          );
          let sent = true;
          await cdp
            .send("Input.synthesizeScrollGesture", {
              x: Math.max(1, Math.min(page.viewportSize().width - 2, a.x)),
              y: Math.max(1, a.y),
              yDistance: -70,
              gestureSourceType: "touch",
              speed: 600,
            })
            .catch((e) => {
              sent = false;
              rec.info.push(`${tag}gesture skipped (${String(e).slice(-40)})`);
            });
          if (!sent) continue;
          await page.waitForTimeout(150);
          const after = await page.evaluate((i) => document.querySelector(`[data-scroll-probe="${i}"]`).scrollTop, a.i);
          if (after <= before) rec.failures.push(`${tag}touch drag does not scroll .${a.name}`);
          else rec.info.push(`${tag}scrolls .${a.name}`);
          await page.evaluate((i) => (document.querySelector(`[data-scroll-probe="${i}"]`).scrollTop = 0), a.i);
        }
        await cdp.detach();
      };
      if (s.touch) await probeScroll("");
      const dir = path.join(outDir, fixture);
      fs.mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, `${s.name}.png`) });
      // a compact setup screen has tabs: look at the others too
      if (fixture.startsWith("setup") && rec.info.includes("compact")) {
        for (const tab of ["car", "field"]) {
          const t = await page.$('[data-fid="step-next"]:not([hidden])');
          if (!t) continue;
          await t.click({ timeout: 5000 });
          await page.waitForTimeout(500);
          const r2 = await page.evaluate(inspect, { SEL, fixture, hasChat: false, tier: "other" });
          rec.failures.push(...r2.failures.map((f) => `[${tab}] ${f}`));
          if (s.touch) await probeScroll(`[${tab}] `);
          const d2 = path.join(outDir, fixture);
          fs.mkdirSync(d2, { recursive: true });
          await page.screenshot({ path: path.join(d2, `${s.name}-${tab}.png`) });
        }
        await (await page.$('[data-fid="tab:track"]'))?.click({ timeout: 5000 }).catch(() => undefined);
      }
      const proofSel = PROOF[fixture];
      if (s.touch && proofSel) {
        // setup screens: the proof runs on the Field tab (Next twice)
        if (fixture.startsWith("setup") && rec.info.includes("compact"))
          for (let k = 0; k < 2; k++) {
            await (
              await page.$('[data-fid="step-next"]:not([hidden])')
            )
              ?.click({ timeout: 5000 })
              .catch(() => undefined);
            await page.waitForTimeout(400);
          }
        const cdp = await ctx.newCDPSession(page);
        const state = () =>
          page.evaluate((sel) => {
            const last = [...document.querySelectorAll(sel)].pop();
            if (!last) return { missing: true };
            const r = last.getBoundingClientRect();
            let top = 0,
              bottom = window.innerHeight,
              scroller = null;
            for (let p = last.parentElement; p; p = p.parentElement) {
              const cs = getComputedStyle(p);
              if (cs.overflowY !== "visible") {
                const pr = p.getBoundingClientRect();
                top = Math.max(top, pr.top);
                bottom = Math.min(bottom, pr.bottom);
                if (
                  !scroller &&
                  (cs.overflowY === "auto" || cs.overflowY === "scroll") &&
                  p.scrollHeight > p.clientHeight + 2
                )
                  scroller = p;
              }
            }
            const pr = scroller?.getBoundingClientRect();
            return {
              visible:
                r.bottom <= bottom + 0.5 &&
                r.bottom > top &&
                (r.top >= top - 0.5 || r.height > bottom - top) &&
                r.width > 0,
              hasScroller: !!scroller,
              scrollTop: scroller ? scroller.scrollTop : 0,
              x: pr ? pr.left + pr.width / 2 : 0,
              y: pr ? (Math.max(pr.top, 0) + Math.min(pr.bottom, window.innerHeight)) / 2 : 0,
            };
          }, proofSel);
        let st = await state();
        let seen = st.visible; // fully in view at some scroll position on the way down
        const start = st.scrollTop;
        if (st.missing) rec.failures.push(`proof: selector missing ${proofSel}`);
        for (let k = 0; k < 14 && !st.missing; k++) {
          if (!st.hasScroller) {
            if (!st.visible) rec.failures.push(`proof: last item (${proofSel}) is cut off and nothing scrolls to it`);
            break;
          }
          await cdp
            .send("Input.synthesizeScrollGesture", {
              x: Math.max(1, Math.min(page.viewportSize().width - 2, st.x)),
              y: Math.max(1, st.y),
              yDistance: -90,
              gestureSourceType: "touch",
              speed: 700,
            })
            .catch((e) => rec.info.push(`proof gesture skipped (${String(e).slice(-40)})`));
          await page.waitForTimeout(450);
          let next = await state();
          seen ||= next.visible;
          if (next.scrollTop <= st.scrollTop) {
            // a slow frame can swallow a fling: one more try before this counts as the end of the area
            await cdp
              .send("Input.synthesizeScrollGesture", {
                x: Math.max(1, Math.min(page.viewportSize().width - 2, st.x)),
                y: Math.max(1, st.y),
                yDistance: -90,
                gestureSourceType: "touch",
                speed: 500,
              })
              .catch(() => undefined);
            await page.waitForTimeout(700);
            next = await state();
            seen ||= next.visible;
          }
          if (next.scrollTop <= st.scrollTop) {
            // the bottom of the scroll area: the last item must be in view by now
            if (!seen)
              rec.failures.push(
                `proof: touch drag stopped moving (scrollTop ${next.scrollTop}) before the last item (${proofSel}) was visible`,
              );
            st = next;
            break;
          }
          st = next;
        }
        if (!st.missing) {
          const fin = await state();
          if (!seen && !rec.failures.some((f) => f.startsWith("proof")))
            rec.failures.push(`proof: last item (${proofSel}) not fully visible`);
          rec.info.push(`proof ${start}->${fin.scrollTop} ${seen ? "last item was fully visible" : "NOT visible"}`);
          const d3 = path.join(outDir, fixture);
          fs.mkdirSync(d3, { recursive: true });
          await page.screenshot({ path: path.join(d3, `${s.name}-scrolled.png`) });
        }
        await cdp.detach();
        if (fixture.startsWith("setup") && rec.info.includes("compact"))
          await page
            .reload({ waitUntil: "domcontentloaded" })
            .then(() => page.waitForSelector(SEL.screen))
            .catch(() => undefined);
      }
    } catch (e) {
      rec.failures.push(`harness error: ${String(e).split("\n").slice(0, 12).join(" / ")}`);
    }
    rec.errors = errors.splice(0);
    rec.ms = Date.now() - t0;
    results.push(rec);
    console.log(
      `${rec.failures.length ? "FAIL" : "ok  "} ${fixture} ${s.name} (${rec.ms} ms)${rec.failures.length ? "\n      " + rec.failures.join("\n      ") : ""}`,
    );
  }
  await ctx?.close();
}
await browser.close();

const names = sizes.map((s) => s.name);
let md = `# UI shots\n\n${new Date().toISOString()} · ${base}\n\n| fixture | ${names.join(" | ")} |\n|---|${names.map(() => "---").join("|")}|\n`;
for (const f of fixtures)
  md += `| ${f} | ${names
    .map((n) => {
      const r = results.find((x) => x.fixture === f && x.size === n);
      return r ? (r.failures.length ? `FAIL (${r.failures.length})` : "ok") : "-";
    })
    .join(" | ")} |\n`;
md += "\n## Failures\n\n";
const failed = results.filter((r) => r.failures.length);
if (!failed.length) md += "none\n";
for (const r of failed)
  md += `- **${r.fixture} @ ${r.size}** (${r.info.join(", ")})\n${r.failures.map((x) => `  - ${x}`).join("\n")}\n`;
md += "\n## Scroll proof (real touch drags)\n\n";
for (const r of results) {
  const pr = r.info.find((x) => x.startsWith("proof "));
  if (pr) md += `- ${r.fixture} @ ${r.size}: ${pr}\n`;
}
const withErr = results.filter((r) => r.errors.length);
md += "\n## Console errors\n\n";
if (!withErr.length) md += "none\n";
for (const r of withErr) md += `- ${r.fixture} @ ${r.size}: ${[...new Set(r.errors)].join(" | ")}\n`;
fs.writeFileSync(path.join(outDir, "report.md"), md);
console.log(`\n${results.length - failed.length}/${results.length} ok; report: ${path.join(outDir, "report.md")}`);
process.exit(failed.length ? 1 : 0);
