import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostEffectSpec } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { MAX_WRITE, patchOf, type Patch } from "./patch.ts";
import type { FileReport } from "./scanner.ts";

export interface FileChange {
  readonly path: string;
  readonly absolute: string;
  readonly created: boolean;
  /** SHA-256 of the file as it was read, or null for a file that must not exist yet. */
  readonly expectedDigest: string | null;
  readonly patch: Patch;
  readonly keys: readonly string[];
}
export interface Plan {
  readonly changes: readonly FileChange[];
  readonly skipped: readonly { path: string; why: string }[];
}

/** A file can be brought up to its template: it is not one itself and the template has keys it lacks. */
export const syncable = (file: FileReport, config: Configuration) =>
  !file.template && file.missing.length > 0 && (file.exists || config.createMissingFile);

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** Adds `KEY=` for every key a file lacks. The template's values are never copied. */
export function plan(workspace: string, files: readonly FileReport[], config: Configuration): Plan {
  const changes: FileChange[] = [];
  const skipped: { path: string; why: string }[] = [];
  for (const file of files) {
    if (file.template || file.missing.length === 0) continue;
    if (!file.exists && !config.createMissingFile) {
      skipped.push({ path: file.path, why: "createMissingFile is off" });
      continue;
    }
    const absolute = join(workspace, file.path);
    if (!file.exists && existsSync(absolute)) {
      skipped.push({ path: file.path, why: "appeared since the scan: rescan" });
      continue;
    }
    let before = "";
    try {
      if (file.exists) before = readFileSync(absolute, "utf8");
    } catch {
      skipped.push({ path: file.path, why: "could not be read" });
      continue;
    }
    const nl = before.includes("\r\n") ? "\r\n" : "\n";
    const added = `${file.missing.map((key) => `${key}=`).join(nl)}${nl}`;
    const after =
      before === "" || before.endsWith("\n") ? before + added : `${before}${nl}${added}`;
    const patch = patchOf(before, after);
    if (!patch) continue;
    if (Buffer.byteLength(patch.newText) > MAX_WRITE) {
      skipped.push({ path: file.path, why: "too large for one write" });
      continue;
    }
    changes.push({
      path: file.path,
      absolute,
      created: !file.exists,
      expectedDigest: file.exists ? digest(before) : null,
      patch,
      keys: file.missing,
    });
  }
  return { changes, skipped };
}

/** Writes each file through the host, which asks the person to approve its diff; stops at the first refusal. */
export async function writeChanges(
  effect: (spec: PluginHostEffectSpec) => Promise<unknown>,
  planned: Plan,
): Promise<{ written: number; files: number; notes: string[] }> {
  let written = 0;
  let files = 0;
  const notes: string[] = [];
  for (const change of planned.changes) {
    try {
      await effect({
        kind: "workspace.write",
        path: change.absolute,
        expectedDigest: change.expectedDigest,
        ...(change.patch.oldText === undefined ? {} : { oldText: change.patch.oldText }),
        newText: change.patch.newText,
      });
      written += change.keys.length;
      files++;
    } catch (error) {
      const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      notes.push(`${change.path} was not written (${why}).`);
      break;
    }
  }
  return { written, files, notes };
}
