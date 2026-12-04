import type { RoadSegment } from "../../src/maps/roadDsl";
export const halfWidth = 7;
const E: RoadSegment[] = [
  { straight: 150 }, // 0 pass A (crossing at its start)
  { turn: 40, radius: 200 },
  { straight: 150 }, // 2 free
  { turn: 110, radius: 90 },
  { straight: 130 },
  { turn: 60, radius: 140 },
  { straight: 80 },
  { turn: 60, radius: 150 },
  { straight: 200 }, // 8 free
];
const W: RoadSegment[] = [
  { straight: 100 }, // 0 pass B, free
  { turn: -90, radius: 100 },
  { straight: 200 },
  { turn: -18, radius: 260 },
  { straight: 60 },
  { turn: 18, radius: 260 },
  { straight: 240 },
  { turn: -180, radius: 27 },
  { straight: 60 },
  { turn: 30, radius: 200 },
  { straight: 60 },
  { turn: -30, radius: 200 },
  { straight: 200 }, // 12 free
];
export const lobes = [
  { heading: 45, segments: E, free: [2, 8] as [number, number] },
  { heading: 315, segments: W, free: [0, 12] as [number, number] },
];
export const extra = {};
