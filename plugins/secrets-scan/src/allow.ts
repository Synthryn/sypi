import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostEffectSpec } from "sypi/sdk/host";
import { MAX_WRITE, patchOf } from "./patch.ts";

export const ALLOW_PATH = ".sypi/secrets-allow.json";

export interface Allowed {
  readonly fingerprint: string;
  readonly rule: string;
  readonly path: string;
  readonly reason: string;
}
export interface Allowlist {
  readonly entries: readonly Allowed[];
  /** Why the file could not be used; the scan then suppresses nothing. */
  readonly error: string | undefined;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.length <= max ? value : undefined;

export function parseAllowlist(source: string): Allowlist {
  try {
    const data = JSON.parse(source) as { version?: unknown; allow?: unknown };
    if (!data || typeof data !== "object" || data.version !== 1 || !Array.isArray(data.allow))
      return { entries: [], error: `${ALLOW_PATH} must be {"version": 1, "allow": [...]}` };
    const entries: Allowed[] = [];
    for (const raw of data.allow as Record<string, unknown>[]) {
      const fingerprint = text(raw?.["fingerprint"], 64);
      const reason = text(raw?.["reason"], 500);
      if (!fingerprint || !/^[0-9a-f]+$/u.test(fingerprint) || reason === undefined)
        return { entries: [], error: `${ALLOW_PATH} has an entry without a fingerprint or reason` };
      entries.push({
        fingerprint,
        rule: text(raw["rule"], 64) ?? "",
        path: text(raw["path"], 400) ?? "",
        reason,
      });
    }
    return { entries, error: undefined };
  } catch {
    return { entries: [], error: `${ALLOW_PATH} is not valid JSON` };
  }
}

/** The allowlist of a workspace; an absent file is an empty list. */
export function readAllowlist(workspace: string): Allowlist {
  const file = join(workspace, ALLOW_PATH);
  try {
    if (!existsSync(file)) return { entries: [], error: undefined };
    if (statSync(file).size > MAX_WRITE * 4)
      return { entries: [], error: `${ALLOW_PATH} is too large` };
    return parseAllowlist(readFileSync(file, "utf8"));
  } catch {
    return { entries: [], error: `${ALLOW_PATH} could not be read` };
  }
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

/** The write that adds one entry; the host shows its diff and asks before anything is written. */
export function allowWrite(workspace: string, entry: Allowed): PluginHostEffectSpec {
  const file = join(workspace, ALLOW_PATH);
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const current = before === "" ? { entries: [], error: undefined } : parseAllowlist(before);
  if (current.error) throw new Error(current.error);
  const entries = [
    ...current.entries.filter((item) => item.fingerprint !== entry.fingerprint),
    entry,
  ];
  const after = `${JSON.stringify({ version: 1, allow: entries }, null, 2)}\n`;
  const patch = patchOf(before, after);
  if (!patch) throw new Error("Nothing to change");
  if (Buffer.byteLength(patch.newText) > MAX_WRITE)
    throw new Error("the allowlist is too large for one write");
  return {
    kind: "workspace.write",
    path: file,
    expectedDigest: before === "" && !existsSync(file) ? null : digest(before),
    ...(patch.oldText === undefined ? {} : { oldText: patch.oldText }),
    newText: patch.newText,
  };
}
