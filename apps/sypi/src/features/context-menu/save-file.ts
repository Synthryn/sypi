import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { realPath } from "../../../../../packages/protocol/src/real-path.ts";

export type SaveResult =
  | { readonly ok: true; readonly path: string }
  | {
      readonly ok: false;
      readonly reason: "outside" | "exists" | "invalid";
      readonly path: string;
    };

/** The nearest folder of `path` that exists, resolved through links. */
function realAncestor(path: string): string {
  let folder = dirname(path);
  while (!existsSync(folder) && dirname(folder) !== folder) folder = dirname(folder);
  return realPath(folder);
}

/** Whether `target` is `base` or below it. */
const within = (base: string, target: string): boolean => {
  const from = relative(base, target);
  return !from.startsWith("..") && !isAbsolute(from);
};

/** Where `name` lands in the workspace, or why it may not: outside it (also through a link), or empty. */
function savePlan(
  workspace: string,
  name: string,
): { readonly path: string } | { readonly reason: "outside" | "invalid"; readonly path: string } {
  const trimmed = name.trim();
  const path = resolve(workspace, trimmed);
  if (trimmed === "" || trimmed.endsWith("/")) return { reason: "invalid", path };
  // Lexically below the workspace, and the nearest existing folder and the file itself (links resolved) still inside it.
  return relative(workspace, path) !== "" &&
    within(workspace, path) &&
    within(realPath(workspace), realAncestor(path)) &&
    (!existsSync(path) || within(realPath(workspace), realPath(path)))
    ? { path }
    : { reason: "outside", path };
}

/**
 * Writes the code to a file inside the workspace. An existing file is only replaced when the
 * caller says so (the sheet asks the person first).
 */
export async function saveCode(
  workspace: string,
  name: string,
  code: string,
  overwrite: boolean,
): Promise<SaveResult> {
  const plan = savePlan(workspace, name);
  if ("reason" in plan) return { ok: false, ...plan };
  if (!overwrite && existsSync(plan.path)) return { ok: false, reason: "exists", path: plan.path };
  await mkdir(dirname(plan.path), { recursive: true });
  await writeFile(plan.path, code.endsWith("\n") ? code : `${code}\n`, "utf8");
  return { ok: true, path: plan.path };
}
