import type { FlagSpec } from "./table.ts";

export const CONNECT_FLAG: FlagSpec = {
  flag: "--connect",
  section: "session",
  value: "dir",
  path: "dir",
  summary: "Attach to the runtime already serving this folder; never start or replace one.",
};
