import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { TurnError } from "@synthryn/sypi/sdk/host";
import type { Agent, Context } from "./engine.ts";
import type { Host } from "./host.ts";
import type { Worktrees } from "./git.ts";

const SHOWN_BYTES = 48_000;
const HISTORY = 10;
const FILE = /^=== FILE: (.+) ===\n([\s\S]*?)\n=== END ===$/gmu;

/** What the model is asked: the goal, how the runs went, and the files it may rewrite. */
function promptFor(context: Context, files: ReadonlyMap<string, string>, listed: string[]): string {
  const { goal, direction, iteration, best, history } = context;
  const shown = [...files].map(([path, text]) => `=== FILE: ${path} ===\n${text}\n=== END ===`);
  return (
    `[Autoresearch, iteration ${iteration}] Goal: ${goal}\n` +
    `The benchmark metric should go ${direction === "min" ? "down" : "up"}. Best so far: ${best.metric}.\n` +
    `Recent runs:\n${history
      .slice(-HISTORY)
      .map(
        (r) =>
          `#${r.iteration}: ${r.metric ?? "no number"} ${r.kept ? "kept" : "discarded"} (${r.note})`,
      )
      .join("\n")}\n\n` +
    `Tracked files: ${listed.join(", ")}\n\n${shown.join("\n")}\n\n` +
    `Make one focused change. Reply with the files you change, each complete, in exactly this form and nothing else that matches it:\n` +
    `=== FILE: path/relative/to/repo ===\n<whole new file content>\n=== END ===`
  );
}

/** Throws if any existing component of `inside` under `base` is a symlink (the final one included). */
function refuseSymlinks(base: string, inside: string, path: string): void {
  let at = base;
  for (const part of inside.split(sep)) {
    at = join(at, part);
    let link: boolean;
    try {
      link = lstatSync(at).isSymbolicLink();
    } catch {
      return; // nothing here yet, so nothing further down exists either
    }
    if (link) throw new Error(`The reply names a path through a symlink: ${path}`);
  }
}

/** Writes each `=== FILE ===` block of `reply` under `root`; a path outside it, inside .git (any case) or through a symlink is refused. Returns the paths. */
export function applyReply(reply: string, root: string): string[] {
  const base = realpathSync(root);
  const written: string[] = [];
  for (const [, path = "", text = ""] of reply.matchAll(FILE)) {
    const target = resolve(base, path.trim());
    const inside = relative(base, target);
    if (
      isAbsolute(path.trim()) ||
      inside.startsWith("..") ||
      inside === "" ||
      inside.split(sep).some((part) => part.toLowerCase() === ".git")
    )
      throw new Error(`The reply names a path outside the worktree: ${path}`);
    refuseSymlinks(base, inside, path);
    mkdirSync(dirname(target), { recursive: true });
    const fd = openSync(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
      0o644,
    );
    try {
      writeSync(fd, `${text}\n`);
    } finally {
      closeSync(fd);
    }
    written.push(inside);
  }
  return written;
}

/** The real agent step: one `model.submit` whose reply the plugin applies itself, inside the worktree only. */
export function modelAgent(host: Host, occurrenceId: string, git: Worktrees): Agent {
  return async (context, cwd, ms, signal) => {
    const listed = await git.files(cwd);
    const files = new Map<string, string>();
    let bytes = 0;
    for (const path of listed) {
      let text: string;
      try {
        text = readFileSync(join(cwd, path), "utf8");
      } catch {
        continue;
      }
      if (text.includes("\0") || bytes + text.length > SHOWN_BYTES) continue;
      bytes += text.length;
      files.set(path, text);
    }
    const answer = await host.effect(
      occurrenceId,
      {
        kind: "model.submit",
        text: promptFor(context, files, listed.slice(0, 200)),
        admission: "read-only",
      },
      ms,
      signal,
    );
    if (answer.status !== "completed") throw new TurnError(answer);
    const value = answer.value as { text?: unknown } | null;
    if (typeof value?.text !== "string") throw new TurnError(answer, "the model sent no text");
    try {
      applyReply(value.text, cwd);
    } catch (error) {
      throw new TurnError(answer, error instanceof Error ? error.message : String(error));
    }
    return value;
  };
}
