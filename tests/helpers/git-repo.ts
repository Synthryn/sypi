import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Plain git for fixtures, with a fixed identity and no user config. */
export function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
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
export function write(root: string, name: string, text: string): void {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}
/** A throwaway repository on `main` with one commit holding a.txt and src/b.txt. */
export interface TestRepo {
  root: string;
  remove(): void;
}
export function makeRepo(): TestRepo {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-git-")));
  sh(root, "init", "-q", "-b", "main");
  sh(root, "config", "user.name", "Ada");
  sh(root, "config", "user.email", "ada@example.test");
  sh(root, "config", "commit.gpgsign", "false");
  // Git for Windows turns autocrlf on system-wide, which `sh` does not read and the plugin's git does.
  sh(root, "config", "core.autocrlf", "false");
  write(root, "a.txt", "one\ntwo\nthree\n");
  write(root, "src/b.txt", "alpha\n");
  sh(root, "add", ".");
  sh(root, "commit", "-q", "-m", "feat: first commit");
  return { root, remove: () => rmSync(root, { recursive: true, force: true }) };
}
