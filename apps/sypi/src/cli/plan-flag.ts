import type { FlagSpec } from "./table.ts";

/** Plan mode starts on only when this flag (or `planMode.startOn`) says so. */
export const PLAN_FLAG: FlagSpec = {
  flag: "--plan",
  default: "off",
  section: "session",
  negatable: true,
  setting: "planMode.startOn",
  summary: "Start in plan mode.",
};
