/**
 * Unfinished features stay hidden from players (roadmap 3.7): every PR must be shippable on its own.
 * `true` = the feature's menu entries show only in debug mode, `false` = for everyone. The PR that finishes a feature flips its entry
 * and adds the player release-note line.
 */
export const FEATURE_PREVIEW = {
  upgrades: true,
  /** Grand Prix (docs/PLAN-v39-grand-prix.md): WP5 flips this to false with the player release-note line. */
  grandPrix: true,
} as const;

export type FeatureId = keyof typeof FEATURE_PREVIEW;

/** Whether a feature's menu entries are shown: always once finished, else only in debug mode. */
export function featureVisible(id: FeatureId, debug: boolean): boolean {
  return !FEATURE_PREVIEW[id] || debug;
}
