import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import type { PluginHostEffectSpec } from "@synthryn/sypi/sdk/host";
import { isAbsolute, relative, resolve } from "node:path";
import type { Finding } from "./findings.ts";

const MAX_FILE = 1_000_000;
export const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** The file's text, or the reason it cannot be used: only plain, small files inside the workspace. */
export function readPlain(workspace: string, file: string): { path: string; text: string } {
  const path = resolve(workspace, file);
  const rel = relative(workspace, path);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel))
    throw new Error(`${file} is outside the workspace`);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) throw new Error(`${file} no longer exists`);
  if (!info.isFile()) throw new Error(`${file} is not a regular file`);
  if (info.size > MAX_FILE) throw new Error(`${file} is too large`);
  return { path, text: readFileSync(path, "utf8") };
}

/** Numbered lines around `line`, the line itself marked. */
export function excerpt(text: string, line: number, around: number): string {
  const all = text.replace(/\n$/u, "").split("\n");
  const from = Math.max(1, line - around);
  const to = Math.min(all.length, line + around);
  const width = String(to).length;
  const out: string[] = [];
  for (let n = from; n <= to; n++)
    out.push(`${n === line ? ">" : " "} ${String(n).padStart(width)} | ${all[n - 1]}`);
  return out.join("\n");
}

/**
 * The host write that applies one suggestion: refused here unless the file is exactly what the review
 * read (`reviewed` is its digest then) and the old text occurs once. The host shows the change and
 * writes the file once the person approves it; the file's new digest follows from `next`.
 */
export function suggestionWrite(
  workspace: string,
  finding: Finding,
  reviewed: string,
): { effect: PluginHostEffectSpec; next: string } {
  const patch = finding.suggestion;
  if (!patch) throw new Error("This finding has no suggested patch.");
  const { path, text } = readPlain(workspace, finding.file);
  if (digest(text) !== reviewed)
    throw new Error(
      `${finding.file} changed after the review; run /review again. Nothing was written.`,
    );
  const at = text.indexOf(patch.old);
  if (at < 0 || text.indexOf(patch.old, at + 1) >= 0)
    throw new Error(
      `The suggested patch no longer matches one place in ${finding.file}. Nothing was written.`,
    );
  const next = `${text.slice(0, at)}${patch.new}${text.slice(at + patch.old.length)}`;
  return {
    effect: {
      kind: "workspace.write",
      path,
      expectedDigest: reviewed,
      oldText: patch.old,
      newText: patch.new,
    },
    next,
  };
}
