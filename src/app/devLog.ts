// Routine diagnostics (timings, renderer notes, state changes) that a player should not see in the console.
// Enabled by default so the sim and the server keep their output; main.ts turns it off unless debug mode is on.
let enabled = true;

export function setDevLog(v: boolean): void {
  enabled = v;
}

export function devLog(...args: unknown[]): void {
  if (enabled) console.info(...args);
}
