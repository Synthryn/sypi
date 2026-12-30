import { textSetting } from "../registry.ts";

export const toolsMoreLabel = textSetting({
  id: "tools.moreLabel",
  default: "show {n} more rows",
  description: "Button under a truncated body; {n} is the number of hidden rows.",
  ui: { tab: "Labels", group: "Tool cards", label: "Show more" },
});
export const toolsPrintedMoreLabel = textSetting({
  id: "tools.printedMoreLabel",
  default: "{n} more, /ui minimal shows them",
  description:
    "Inline mode: line in place of the button under a truncated body, which nobody can press in the terminal's scrollback; {n} is how much is left out.",
  ui: { tab: "Labels", group: "Tool cards", label: "Show more, inline" },
});
export const toolsLessLabel = textSetting({
  id: "tools.lessLabel",
  default: "show less",
  description: "Button that shortens a fully shown body again.",
  ui: { tab: "Labels", group: "Tool cards", label: "Show less" },
});
