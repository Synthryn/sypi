import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Plain git for fixtures, with a fixed identity and no user config. */
export function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Ada",
      GIT_AUTHOR_EMAIL: "ada@example.test",
      GIT_COMMITTER_NAME: "Ada",
      GIT_COMMITTER_EMAIL: "ada@example.test",
    },
  });
}
export function put(root: string, name: string, content: string | Buffer): void {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), content);
}
export interface TestRepo {
  readonly root: string;
  remove(): void;
}

/**
 * A repository where `main` and `side` both changed `files` from `base`; the merge of `side` into
 * `main` has stopped on the conflicts (extra `config` args set e.g. merge.conflictStyle).
 */
export function conflicted(
  files: Record<string, { base: string | Buffer; main: string | Buffer; side: string | Buffer }>,
  config: readonly [string, string][] = [],
): TestRepo {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-conflicts-")));
  sh(root, "init", "-q", "-b", "main");
  for (const [key, value] of [
    ["user.name", "Ada"],
    ["user.email", "ada@example.test"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
    ...config,
  ] as const)
    sh(root, "config", key, value);
  const commit = (which: "base" | "main" | "side", message: string) => {
    for (const [name, versions] of Object.entries(files)) put(root, name, versions[which]);
    sh(root, "add", "-A");
    sh(root, "commit", "-q", "-m", message);
  };
  commit("base", "base");
  sh(root, "switch", "-q", "-c", "side");
  commit("side", "side change");
  sh(root, "switch", "-q", "main");
  commit("main", "main change");
  try {
    sh(root, "merge", "side");
  } catch {
    // A merge that stops on conflicts exits non-zero; that is the fixture.
  }
  return { root, remove: () => rmSync(root, { recursive: true, force: true }) };
}
