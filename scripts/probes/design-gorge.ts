import type { RoadSegment } from "../../src/maps/roadDsl";
export const halfWidth = 8;
const C: RoadSegment[] = [
  // east leg (heading 90): the town straight, then the valley road along the river
  { straight: 300 }, // 0 town straight
  { turn: -25, radius: 130 }, // 1
  { straight: 40 }, // 2
  { turn: 25, radius: 130 }, // 3
  { straight: 280 }, // 4 crossing 1
  { turn: 35, radius: 150 }, // 5
  { straight: 140 }, // 6
  { turn: -35, radius: 150 }, // 7
  { straight: 160 }, // 8
  { turn: -90, radius: 90 }, // 9 SE corner
  // north leg (heading 0)
  { straight: 200 }, // 10 crossing 2
  { turn: -30, radius: 140 }, // 11
  { straight: 40 }, // 12
  { turn: 30, radius: 140 }, // 13
  { straight: 100 }, // 14 free B
  { turn: 25, radius: 160 }, // 15
  { straight: 120 }, // 16
  { turn: -25, radius: 160 }, // 17
  { straight: 100 }, // 18
  { turn: -90, radius: 85 }, // 19 NE corner
  // west leg (heading -90): crossing 3, the quarry ledge, the summit tunnel, the jump straight
  { straight: 240 }, // 20 crossing 3
  { turn: -30, radius: 150 }, // 21
  { straight: 70 }, // 22
  { turn: 30, radius: 150 }, // 23
  { straight: 60 }, // 24
  { turn: -160, radius: 40 }, // 25 quarry switchback 1 (left)
  { straight: 70 }, // 26
  { turn: 160, radius: 40 }, // 27 switchback 2 (right)
  { straight: 600 }, // 28 free C: tunnel, then the jump straight
  { turn: -90, radius: 70 }, // 29 NW corner
  // south leg (heading -180): the descent beside the trestle
  { straight: 60 }, // 30
  { turn: 25, radius: 200 }, // 31
  { turn: -25, radius: 200 }, // 32
  { straight: 50 }, // 33 trestle
  { turn: -35, radius: 120 }, // 34
  { turn: 35, radius: 120 }, // 35
  { straight: 40 }, // 36
  { turn: -90, radius: 90 }, // 37 SW corner back into the town
];
export const lobes = [{ heading: 90, segments: C, free: [28, 14] as [number, number] }];
export const extra = {};
