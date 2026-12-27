import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { realPath } from "../../../protocol/src/real-path.ts";

const FILE = "runtime-id";
const SHAPE = /^private-[a-f0-9]{32}$/u;

function pinned(stateDirectory: string): string | undefined {
  try {
    const id = readFileSync(join(stateDirectory, FILE), "utf8").trim();
    return SHAPE.test(id) ? id : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * The id every session of this state directory is stored under. It travels with the directory, so a
 * moved or restored one keeps its sessions; until it is pinned it derives from the path.
 */
export function runtimeIdFor(stateDirectory: string): string {
  return (
    pinned(stateDirectory) ??
    `private-${createHash("sha256").update(realPath(stateDirectory)).digest("hex").slice(0, 32)}`
  );
}

/** Pins the id once, adopting the one the journal's newest event is already stored under. */
export function pinRuntimeId(database: DatabaseSync, stateDirectory: string): void {
  if (pinned(stateDirectory) !== undefined) return;
  const row = database
    .prepare(
      "SELECT runtime_id FROM journal_events WHERE runtime_id GLOB 'private-*' ORDER BY length(sequence) DESC, sequence DESC LIMIT 1",
    )
    .get() as { readonly runtime_id: string } | undefined;
  const id = row && SHAPE.test(row.runtime_id) ? row.runtime_id : runtimeIdFor(stateDirectory);
  writeFileSync(join(stateDirectory, FILE), `${id}\n`, { mode: 0o600 });
}
