// Unit suites: server (origin allowlist). Pure logic.
import { isOriginAllowed as ok, parseAllowedOrigins as parse } from "../server/origin";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitSuite } from "./unitChecks";

function originSuite(r: UnitRecorder): void {
  r.eq("unset -> null", parse(undefined), null);
  r.eq("empty -> null", parse(""), null);
  r.eq("blanks and commas -> null", parse(" , ,"), null);
  r.eq("null list allows all", ok("https://x.test", null), true);
  const l = parse(" HTTPS://A.test/ , https://b.test:8443 ,,");
  r.eq("parse trims, lowercases, strips slash", l, ["https://a.test", "https://b.test:8443"]);
  r.eq("exact, case and trailing slash", ok("https://A.test/", l), true);
  r.eq("exact with port", ok("https://b.test:8443", l), true);
  r.eq("scheme mismatch", ok("http://a.test", l), false);
  r.eq("port missing", ok("https://b.test", l), false);
  r.eq("port extra", ok("https://a.test:8443", l), false);
  r.eq("other origin", ok("https://c.test", l), false);
  const w = parse("https://*.example.pages.dev");
  r.eq("wildcard one label", ok("https://abc123.example.pages.dev", w), true);
  r.eq("wildcard hyphen label", ok("https://a-1.example.pages.dev", w), true);
  r.eq("wildcard two labels", ok("https://a.b.example.pages.dev", w), false);
  r.eq("wildcard bare domain", ok("https://example.pages.dev", w), false);
  r.eq("wildcard lookalike prefix", ok("https://evil-example.pages.dev", w), false);
  r.eq("wildcard suffix trick", ok("https://abc.example.pages.dev.evil.com", w), false);
  r.eq("wildcard http", ok("http://abc.example.pages.dev", w), false);
  r.eq("wildcard other port", ok("https://abc.example.pages.dev:444", w), false);
  r.eq("wildcard empty label", ok("https://.example.pages.dev", w), false);
  r.eq("wildcard slash injection", ok("https://a/b.example.pages.dev", w), false);
  const wp = parse("https://*.example.dev:8443");
  r.eq("wildcard with port", ok("https://x.example.dev:8443", wp), true);
  r.eq("wildcard with port missing", ok("https://x.example.dev", wp), false);
  r.eq("mixed list", ok("https://z.example.pages.dev", parse("https://a.test, https://*.example.pages.dev")), true);
}

export function serverSuites(): UnitSuite[] {
  return [{ name: "unit: server origin allowlist", run: originSuite }];
}
