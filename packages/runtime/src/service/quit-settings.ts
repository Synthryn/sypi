import { join } from "node:path";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";

export type QuitChoice = "continue" | "stop" | null;

/** A user preference, not a grant to resume interrupted work. */
export function openQuitSettings(stateDirectory: string, workspaceDirectory: string) {
  const path = join(
    openPrivateSubdirectory(stateDirectory, workspaceDirectory, "settings"),
    "quit.json",
  );
  function read(): QuitChoice {
    const value = readPrivateJson(path, 256);
    if (value === undefined) return null;
    if (value === null || value === "continue" || value === "stop") return value;
    throw new TypeError("invalid remembered quit choice");
  }
  return {
    read,
    write(choice: QuitChoice): void {
      writePrivateJsonAtomic(path, choice, 256);
    },
  };
}
