import type { RoadSegment } from "../../src/maps/roadDsl";
export const halfWidth = 8;
const C: RoadSegment[] = [
  { straight: 380 }, // 0 main straight
  { turn: 45, radius: 240 },
  { straight: 40 },
  { turn: -30, radius: 300 },
  { straight: 40 },
  { turn: 60, radius: 200 },
  { straight: 60 },
  { turn: 50, radius: 170 },
  { turn: -25, radius: 220 },
  { turn: 70, radius: 180 },
  { straight: 120 }, // 10 free (heading 170)
  { turn: 40, radius: 250 },
  { turn: -20, radius: 350 },
  { turn: 50, radius: 200 },
  { straight: 80 }, // 14 free (heading 240)
  { turn: 35, radius: 220 },
  { turn: -30, radius: 260 },
  { turn: 60, radius: 150 },
  { straight: 100 },
  { turn: 55, radius: 170 },
  { straight: 150 },
];
export const lobes = [{ heading: 0, segments: C, free: [10, 14] as [number, number] }];
export const extra = {};
