// The menu's screen key and the "same setup visit" rule (pure). A Customize view is the setup screen's key plus ":customize".

const SUFFIX = ":customize";

/** The key of a screen: its base key, plus ":customize" while the garage is open over a setup screen. */
export function screenKeyFor(base: string, customizing: boolean): string {
  return customizing ? base + SUFFIX : base;
}

/** True when two keys are the same visit to a setup screen (a trip to Customize and back keeps its view state). */
export function sameSetupVisit(a: string, b: string): boolean {
  const strip = (k: string): string => (k.endsWith(SUFFIX) ? k.slice(0, -SUFFIX.length) : k);
  return strip(a) === strip(b);
}
