import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { EffectFailure, EffectRefusal, type EffectBackend } from "../effects.ts";
import type { PluginHostServices } from "../host-services.ts";
import { isDeniedPath } from "../../tools/denied-paths.ts";

const MAX_FILE_BYTES = 1_048_576;
export const fileDigest = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * The absolute, symlink-free place of `path` inside the workspace, or why it cannot be used. With
 * `create`, folders that do not exist yet are allowed and listed in `missing` (workspace-relative,
 * outermost first); the folder that does exist must be a directory inside the workspace.
 */
function resolveTarget(
  workspace: string,
  path: string,
  create: boolean,
): { path: string; missing: string[] } {
  const root = realpathSync(workspace);
  const target = resolve(root, path);
  const inside = (candidate: string): boolean => {
    const rel = relative(root, candidate);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  if (path.includes("\0") || !inside(target) || target === root)
    throw new EffectFailure({ effects: "none", reason: "outside-workspace" });
  let existing = dirname(target);
  const names: string[] = [];
  let folder: string;
  try {
    // A dangling link still exists to lstat, so it fails the realpath below instead of being created over.
    while (!lstatSync(existing, { throwIfNoEntry: false })) {
      if (!create) throw new Error("missing folder");
      names.unshift(basename(existing));
      existing = dirname(existing);
    }
    folder = realpathSync(existing);
    if (!statSync(folder).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new EffectFailure({ effects: "none", reason: "folder-missing" });
  }
  if (!inside(folder)) throw new EffectFailure({ effects: "none", reason: "outside-workspace" });
  const missing = names.map((_, index) =>
    relative(root, join(folder, ...names.slice(0, index + 1))),
  );
  const resolved = join(folder, ...names, basename(target));
  if (isDeniedPath(resolved)) throw new EffectFailure({ effects: "none", reason: "path-denied" });
  return { path: resolved, missing };
}

/** The absolute, symlink-free place of `path` inside the workspace, or why it cannot be used. */
function workspacePath(workspace: string, path: string): string {
  return resolveTarget(workspace, path, false).path;
}

/** The file's text and digest, or undefined when it does not exist; only plain, small files qualify. */
function readPlain(path: string): { text: string; digest: string } | undefined {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return undefined;
  if (!info.isFile()) throw new EffectFailure({ effects: "none", reason: "not-a-regular-file" });
  if (info.size > MAX_FILE_BYTES)
    throw new EffectFailure({ effects: "none", reason: "file-too-large" });
  const text = readFileSync(path, "utf8");
  return { text, digest: fileDigest(text) };
}

/** `workspace.open`: asks the attached clients to show a workspace file in their editor pane. */
export function createOpenBackend(workspace: string, services: PluginHostServices): EffectBackend {
  return {
    capMs: 5000,
    async prepare(effect, context) {
      if (effect.kind !== "workspace.open") throw new EffectRefusal("unavailable");
      const identity = context.occurrence.identity;
      if (!identity) throw new EffectRefusal("not-authorized");
      const path = workspacePath(workspace, effect.path);
      if (!readPlain(path)) throw new EffectFailure({ effects: "none", reason: "file-missing" });
      return {
        dispatch: () => {
          const delivered =
            services.openFile?.({
              identity,
              path,
              ...(effect.line === undefined ? {} : { line: effect.line }),
            }) ?? false;
          return Promise.resolve({ status: delivered ? "requested" : "unavailable" });
        },
        release() {},
      };
    },
  };
}

/** The file after the effect, or why it cannot be written; nothing is written here. */
function planned(
  workspace: string,
  effect: Extract<Parameters<EffectBackend["prepare"]>[0], { kind: "workspace.write" }>,
): {
  path: string;
  missing: string[];
  next: string;
  current: { text: string; digest: string } | undefined;
} {
  const { path, missing } = resolveTarget(workspace, effect.path, true);
  const current = readPlain(path);
  if (effect.expectedDigest === null) {
    if (current) throw new EffectFailure({ effects: "none", reason: "file-exists" });
  } else if (current?.digest !== effect.expectedDigest)
    throw new EffectFailure({ effects: "none", reason: "file-changed" });
  let next = effect.newText;
  if (effect.oldText !== undefined && current) {
    const at = current.text.indexOf(effect.oldText);
    if (at < 0 || current.text.indexOf(effect.oldText, at + 1) >= 0)
      throw new EffectFailure({ effects: "none", reason: "patch-does-not-match-once" });
    next = `${current.text.slice(0, at)}${effect.newText}${current.text.slice(at + effect.oldText.length)}`;
  }
  if (Buffer.byteLength(next) > MAX_FILE_BYTES)
    throw new EffectFailure({ effects: "none", reason: "file-too-large" });
  return { path, missing, next, current };
}

/**
 * `workspace.write`: the approval dock has already shown the change and the person allowed it. The
 * file must still be what the package read (its digest) and is replaced whole, by a temporary file
 * in the same folder renamed over it, so a failed write never leaves half a file.
 */
export function createWriteBackend(workspace: string): EffectBackend {
  return {
    capMs: 120_000,
    async prepare(effect, context) {
      if (effect.kind !== "workspace.write") throw new EffectRefusal("unavailable");
      planned(workspace, effect);
      return {
        dispatch: () => {
          context.assertCurrent();
          // Checked again at the last moment: the person may have taken a while to answer.
          const { path, missing, next, current } = planned(workspace, effect);
          for (const folder of missing)
            mkdirSync(join(realpathSync(workspace), folder), { mode: 0o755 });
          const temporary = `${path}.${randomUUID().slice(0, 8)}.tmp`;
          try {
            writeFileSync(temporary, next, {
              flag: "wx",
              mode: current ? lstatSync(path).mode & 0o777 : 0o644,
            });
            renameSync(temporary, path);
          } catch (error) {
            try {
              unlinkSync(temporary);
            } catch {
              // never created
            }
            throw error;
          }
          return Promise.resolve({
            status: "written",
            digest: fileDigest(next),
            bytes: Buffer.byteLength(next),
          });
        },
        release() {},
      };
    },
  };
}

/** What the approval dock shows for a write: the effect with the file's current text as `oldText` when it replaces a whole file. */
export function describeWrite(workspace: string, effect: unknown): string {
  const write = effect as {
    kind: string;
    path: string;
    oldText?: string;
    expectedDigest: string | null;
  };
  let shown: Record<string, unknown> = write;
  try {
    const { path, missing } = resolveTarget(workspace, write.path, true);
    if (missing.length > 0) shown = { ...shown, createsFolders: missing.map((m) => `${m}/`) };
    if (write.oldText === undefined && write.expectedDigest !== null) {
      const current = readPlain(path);
      if (current && current.text.length <= 65_536) shown = { ...shown, oldText: current.text };
    }
  } catch {
    // The write itself reports what is wrong with the path.
  }
  return JSON.stringify(shown);
}
