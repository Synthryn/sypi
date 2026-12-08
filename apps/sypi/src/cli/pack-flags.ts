import { MODES } from "./modes.ts";
import type { FlagSpec } from "./table.ts";

/** The flags of `sypi --pack` and `sypi --unpack`. */
export const PACK_FLAGS: readonly FlagSpec[] = [
  {
    flag: "--pack",
    section: "maintenance",
    summary: "Write a session to a pack file.",
    mode: MODES["pack"],
  },
  {
    flag: "--unpack",
    section: "maintenance",
    summary: "Import a session from a pack file.",
    mode: MODES["unpack"],
  },
];
