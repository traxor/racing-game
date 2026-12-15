import { THAMES_REACH } from "../../src/maps/thamesReach";
export default async function (): Promise<void> {
  console.log(JSON.stringify(THAMES_REACH.surfaces), JSON.stringify(THAMES_REACH.phases), JSON.stringify(THAMES_REACH.tunnels), JSON.stringify(THAMES_REACH.jumps), JSON.stringify(THAMES_REACH.events));
}
