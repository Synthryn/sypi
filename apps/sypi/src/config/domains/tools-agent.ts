import { textSetting } from "../registry.ts";

/** The chip on a tool card that says which provider's own agent did the thing by itself. */
export const toolsRanBy = textSetting({
  id: "tools.ranBy",
  default: "run by {agent}",
  empty: true,
  description:
    "Chip on a card of something a provider's own agent did itself; {agent} names it. Empty hides the chip.",
  ui: { tab: "Labels", group: "Tool cards", label: "Run-by label" },
});
