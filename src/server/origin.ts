// Origin allowlist for the WebSocket upgrade (pure, DOM-free). `ALLOWED_ORIGINS` is a comma-separated list of
// origins; unset or empty means "allow all". Entries are compared lowercase without a trailing slash; scheme and port
// must match exactly. One wildcard form: `https://*.example.pages.dev` matches exactly one extra DNS label.

function normalise(o: string): string {
  return o.trim().toLowerCase().replace(/\/+$/, "");
}

/** Parses the env value. null = no allowlist (allow all): unset, empty, or only blanks/commas. */
export function parseAllowedOrigins(raw: string | undefined): string[] | null {
  if (!raw) return null;
  const list = raw
    .split(",")
    .map(normalise)
    .filter((s) => s.length > 0);
  return list.length > 0 ? list : null;
}

/** True when `origin` is allowed by `list` (null = allow all). */
export function isOriginAllowed(origin: string, list: string[] | null): boolean {
  if (list === null) return true;
  const o = normalise(origin);
  for (const entry of list) {
    const star = entry.indexOf("://*.");
    if (star < 0) {
      if (o === entry) return true;
      continue;
    }
    const scheme = entry.slice(0, star + 3); // "https://"
    const suffix = entry.slice(star + 4); // ".example.pages.dev[:port]"
    if (!o.startsWith(scheme) || !o.endsWith(suffix)) continue;
    const label = o.slice(scheme.length, o.length - suffix.length);
    if (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) return true;
  }
  return false;
}
