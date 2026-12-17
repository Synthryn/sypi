import { choiceSetting } from "../registry.ts";

export const toolsBox = choiceSetting({
  id: "tools.box",
  default: "tint",
  options: ["tint", "rounded", "square", "bar", "none"] as const,
  description:
    "How a tool's output is framed: tint (a soft surface in Minimal, no frame in Full and Zen), rounded (a line with rounded corners, as Oh My Pi draws it), square (a line with square corners), bar (a coloured bar at the left) or none (no frame at all).",
  ui: { tab: "Chat", group: "Tool cards", label: "Box style" },
});
