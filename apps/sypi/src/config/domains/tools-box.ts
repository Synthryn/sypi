import { boolSetting, choiceSetting } from "../registry.ts";

export const toolsBox = choiceSetting({
  id: "tools.box",
  default: "tint",
  options: ["tint", "rounded", "square", "bar", "none"] as const,
  description:
    "How a tool's output is framed: tint (a soft surface in Minimal, no frame in Full and Zen), rounded (a line with rounded corners, as Oh My Pi draws it), square (a line with square corners), bar (a coloured bar at the left) or none (no frame at all).",
  ui: { tab: "Chat", group: "Tool cards", label: "Box style" },
});

export const toolsShellColors = boolSetting({
  id: "tools.shellColors",
  default: true,
  description:
    "Draw the colours a command printed (the 16 standard colours, bold, dim and underline) in the bash card; off shows its output as plain text with the colour codes removed.",
  ui: { tab: "Chat", group: "Tool cards", label: "Colours in shell output" },
});

export const toolsShowElapsed = boolSetting({
  id: "tools.showElapsed",
  default: true,
  description: "Show how long each tool call took.",
  ui: { tab: "Chat", group: "Tool cards", label: "Show elapsed time" },
});
