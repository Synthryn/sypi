import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TICK_WAIT_MS = 100;

/**
 * "Now" as file timestamps record it, taken at the first timestamp tick after the call.
 * Linux stamps files from a coarse clock that trails Date.now() by up to a tick, so only a
 * probe's own mtime orders saves against the reference; waiting for a fresh tick keeps files
 * saved before the call strictly older. The probe lives outside the workspace and is removed
 * before returning; undefined means no reference could be taken, and callers must then treat
 * every file as changed.
 */
export async function filesystemNow(directory = tmpdir()): Promise<number | undefined> {
  let probe: string | undefined;
  try {
    probe = await mkdtemp(join(directory, "sypi-code-clock-"));
    const file = join(probe, "now");
    await writeFile(file, "");
    const before = (await stat(file)).mtimeMs;
    const deadline = Date.now() + TICK_WAIT_MS;
    while (Date.now() < deadline) {
      await writeFile(file, "");
      const now = (await stat(file)).mtimeMs;
      if (now > before) return now;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (probe) await rm(probe, { recursive: true, force: true });
  }
}

/** Whether `file` may have been written at or after `reference` (or no reference exists). */
export function changedSince(file: string, reference: number | undefined): boolean {
  // Same tick counts as changed: a save in the reference's own tick may have followed it.
  return reference === undefined || statSync(file).mtimeMs >= reference;
}
