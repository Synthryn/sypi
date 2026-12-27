import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import { removeSpool } from "../artifacts/output-spool.ts";

const sessionKey = (identity: Record<string, unknown>): string =>
  JSON.stringify([identity["runtimeId"], identity["historyId"], identity["sessionId"]]);

function names(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The session a stored record says it belongs to; `undefined` for one that cannot be read. */
function owner(path: string): string | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    const scope = isRecord(value) ? value["scope"] : undefined;
    const identity = isRecord(scope) ? scope["identity"] : undefined;
    return isRecord(identity) ? sessionKey(identity) : undefined;
  } catch {
    return undefined;
  }
}

/** Removes the saved views, stored originals, request receipts and refusal words of erased sessions. */
export function removeSessionFiles(
  stateDirectory: string,
  erased: readonly EventHistoryIdentity[],
): void {
  if (erased.length === 0) return;
  const keys = new Set(erased.map((identity) => sessionKey({ ...identity })));
  const views = new Set([...keys].map((key) => createHash("sha256").update(key).digest("hex")));
  const saved = join(stateDirectory, "session-views");
  for (const name of names(saved))
    if (views.has(name.slice(0, 64))) rmSync(join(saved, name), { force: true });
  for (const [area, suffix] of [
    ["originals", ".json"],
    ["contributor-receipts", ".json"],
    ["tool-timings", "-refused.json"],
  ] as const) {
    for (const name of names(join(stateDirectory, area))) {
      if (!name.endsWith(suffix)) continue;
      const path = join(stateDirectory, area, name);
      const key = owner(path);
      if (key === undefined || !keys.has(key)) continue;
      // The output files first: the record is what says whose they are.
      if (area === "originals") removeSpool(path);
      rmSync(path, { force: true });
      rmSync(`${path}.lifetime`, { force: true });
    }
  }
}
