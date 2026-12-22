import type { FlagSpec } from "./table.ts";

export const PLAN_FLAG: FlagSpec = {
  flag: "--plan",
  default: "off",
  section: "session",
  negatable: true,
  setting: "planMode.startOn",
  summary: "Start in plan mode.",
};
