// Unit suites: deploy (server URL, renderer choice). Pure logic.
import { defaultServerUrl, pickServerUrl } from "../net/defaultServerUrl";
import { chooseRenderer, prefersWebGLByDefault } from "../input/deviceProfile";
import { BUILD_INFO, formatBuildLabel } from "../buildInfo";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitSuite } from "./unitChecks";

function serverUrlSuite(r: UnitRecorder): void {
  const https = { protocol: "https:", hostname: "game.pages.dev" };
  const http = { protocol: "http:", hostname: "192.168.1.5" };
  r.eq("env wss used", defaultServerUrl("wss://a.fly.dev", https), "wss://a.fly.dev");
  r.eq("env ws used", defaultServerUrl("ws://a.test:9", http), "ws://a.test:9");
  r.eq("env trimmed", defaultServerUrl("  wss://a.fly.dev \n", https), "wss://a.fly.dev");
  r.eq("env unset: https -> wss", defaultServerUrl(undefined, https), "wss://game.pages.dev:8787");
  r.eq("env unset: http -> ws", defaultServerUrl(undefined, http), "ws://192.168.1.5:8787");
  r.eq("env blank", defaultServerUrl("   ", http), "ws://192.168.1.5:8787");
  r.eq("env junk", defaultServerUrl("not a url", http), "ws://192.168.1.5:8787");
  r.eq("env http rejected", defaultServerUrl("https://a.fly.dev", https), "wss://game.pages.dev:8787");
  r.eq("env scheme only rejected", defaultServerUrl("wss://", https), "wss://game.pages.dev:8787");
  r.eq("empty hostname", defaultServerUrl(undefined, { protocol: "http:", hostname: "" }), "ws://localhost:8787");

  const fb = "wss://real.fly.dev";
  r.eq("saved wins", pickServerUrl("wss://mine.example", fb, "game.pages.dev"), "wss://mine.example");
  r.eq("no saved", pickServerUrl(undefined, fb, "game.pages.dev"), fb);
  r.eq("invalid saved", pickServerUrl("http://x", fb, "game.pages.dev"), fb);
  r.eq("saved localhost ignored on real site", pickServerUrl("ws://localhost:8787", fb, "game.pages.dev"), fb);
  r.eq("saved 127.x ignored on real site", pickServerUrl("ws://127.0.0.1:8787", fb, "game.pages.dev"), fb);
  r.eq("saved ::1 ignored on real site", pickServerUrl("ws://[::1]:8787", fb, "game.pages.dev"), fb);
  r.eq(
    "saved localhost kept on localhost",
    pickServerUrl("ws://localhost:8787", fb, "localhost"),
    "ws://localhost:8787",
  );
  r.eq(
    "saved loopback kept on 127.0.0.1 page",
    pickServerUrl("ws://127.0.0.1:8787", fb, "127.0.0.1"),
    "ws://127.0.0.1:8787",
  );
  r.eq(
    "saved LAN kept on real site",
    pickServerUrl("ws://192.168.1.5:8787", fb, "game.pages.dev"),
    "ws://192.168.1.5:8787",
  );
}

function rendererSuite(r: UnitRecorder): void {
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15";
  r.ok("iPhone UA", prefersWebGLByDefault({ ua: iphone, maxTouchPoints: 5 }));
  r.ok("iPad UA", prefersWebGLByDefault({ ua: "Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X)", maxTouchPoints: 5 }));
  r.ok("iPadOS Mac UA with touch", prefersWebGLByDefault({ ua: mac, maxTouchPoints: 5 }));
  r.ok("real Mac", !prefersWebGLByDefault({ ua: mac, maxTouchPoints: 0 }));
  r.ok("Windows", !prefersWebGLByDefault({ ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 10 }));
  r.ok("Android", !prefersWebGLByDefault({ ua: "Mozilla/5.0 (Linux; Android 14; Pixel 8)", maxTouchPoints: 5 }));

  const c = chooseRenderer;
  r.eq("desktop auto", c({ urlEngine: null, setting: "auto", appleMobile: false }), "webgpu");
  r.eq("ios auto", c({ urlEngine: null, setting: "auto", appleMobile: true }), "webgl");
  r.eq("desktop webgl setting", c({ urlEngine: null, setting: "webgl", appleMobile: false }), "webgl");
  r.eq("ios webgpu setting", c({ urlEngine: null, setting: "webgpu", appleMobile: true }), "webgpu");
  r.eq("url webgl wins", c({ urlEngine: "webgl", setting: "webgpu", appleMobile: false }), "webgl");
  r.eq("url webgpu wins", c({ urlEngine: "webgpu", setting: "webgl", appleMobile: true }), "webgpu");
  r.eq("unknown url engine ignored", c({ urlEngine: "x", setting: "auto", appleMobile: true }), "webgl");
}

function buildInfoSuite(r: UnitRecorder): void {
  // under npm run sim Vite serves the sources, so the defines are set (the fallback only applies outside Vite)
  r.ok("version is semver", /^\d+\.\d+\.\d+$/.test(BUILD_INFO.version) || BUILD_INFO.version === "0.0.0-dev");
  r.ok("commit set", BUILD_INFO.commit.length > 0);
  const info = { version: "0.12.0", commit: "8d9a80f", built: "x", mode: "production" };
  r.eq("player label", formatBuildLabel(info, { debug: false }), "v0.12.0");
  r.eq("player label ignores server", formatBuildLabel(info, { debug: false, serverVersion: "0.12.0" }), "v0.12.0");
  r.eq("debug label", formatBuildLabel(info, { debug: true }), "v0.12.0+8d9a80f · production · DEBUG");
  r.eq(
    "debug label with server",
    formatBuildLabel(info, { debug: true, serverVersion: "0.11.0" }),
    "v0.12.0+8d9a80f · production · DEBUG · server v0.11.0",
  );
}

export function deploySuites(): UnitSuite[] {
  return [
    { name: "unit: default server url", run: serverUrlSuite },
    { name: "unit: renderer choice", run: rendererSuite },
    { name: "unit: build info", run: buildInfoSuite },
  ];
}
