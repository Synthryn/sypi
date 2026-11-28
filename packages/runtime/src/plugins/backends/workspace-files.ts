import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { EffectFailure, EffectRefusal, type EffectBackend } from "../effects.ts";
import type { PluginHostServices } from "../host-services.ts";

const MAX_FILE_BYTES = 1_048_576;
export const fileDigest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The absolute, symlink-free place of `path` inside the workspace, or why it cannot be used. */
export function workspacePath(workspace: string, path: string): string {
  const root = realpathSync(workspace);
  const target = resolve(root, path);
  const inside = (candidate: string): boolean => {
    const rel = relative(root, candidate);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  if (path.includes("\0") || !inside(target) || target === root)
    throw new EffectFailure({ effects: "none", reason: "outside-workspace" });
  let folder: string;
  try {
    folder = realpathSync(dirname(target));
  } catch {
    throw new EffectFailure({ effects: "none", reason: "folder-missing" });
  }
  if (!inside(folder)) throw new EffectFailure({ effects: "none", reason: "outside-workspace" });
  return join(folder, basename(target));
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
): { path: string; next: string; current: { text: string; digest: string } | undefined } {
  const path = workspacePath(workspace, effect.path);
  const current = readPlain(path);
  if (effect.expectedDigest === null ? current : current?.digest !== effect.expectedDigest)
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
  return { path, next, current };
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
          const { path, next, current } = planned(workspace, effect);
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
  if (write.oldText === undefined && write.expectedDigest !== null) {
    try {
      const current = readPlain(workspacePath(workspace, write.path));
      if (current && current.text.length <= 65_536)
        return JSON.stringify({ ...write, oldText: current.text });
    } catch {
      // The write itself reports what is wrong with the path.
    }
  }
  return JSON.stringify(write);
}
