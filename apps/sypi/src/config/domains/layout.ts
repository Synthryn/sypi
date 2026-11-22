import { choiceSetting } from "../registry.ts";

export const density = choiceSetting({
  id: "layout.density",
  default: "comfortable",
  options: ["comfortable", "compact"] as const,
  description: "Spacing between and inside surfaces.",
  ui: { tab: "Appearance", group: "Layout", label: "Density" },
});
