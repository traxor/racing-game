// The results side column's Grand Prix points panel (order 20, between the kill cam reel and the cash panel).
import { cupPanelFor } from "./cupView";
import { registerResultsPanel } from "./resultsPanels";

registerResultsPanel({
  id: "cup",
  order: 20,
  render: (result) =>
    result.cup
      ? cupPanelFor(result.cup.run, result.cup.before, { record: result.cup.record, cash: result.cup.cash })
      : null,
});
