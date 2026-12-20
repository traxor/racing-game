// When the pad may vibrate (pure; App.syncRumble reads it): a live race on screen, the window in front, and no kill cam replay
// playing (the wait for the respawn is a replay of an earlier moment: a rumble would be the car's, not the picture's).
export function rumbleOn(raceOnScreen: boolean, windowInFront: boolean, killCamPlaying: boolean): boolean {
  return raceOnScreen && windowInFront && !killCamPlaying;
}
