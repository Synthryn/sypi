import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const identity = [
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@example.com",
  "-c",
  "commit.gpgsign=false",
];

/** A throwaway git repository with one commit of `files`. */
export function makeRepo(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-review-")));
  const git = (...args: string[]) =>
    execFileSync("git", [...identity, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
  const put = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  git("init", "-q", "-b", "main");
  for (const [name, text] of Object.entries(files)) put(name, text);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { root, git, put, remove: () => rmSync(root, { recursive: true, force: true }) };
}

export const BASE = {
  "src/a.ts": "export const a = 1;\nexport function f(x: number) {\n  return x / 0;\n}\n",
  "src/b.ts": "export const b = 2;\n",
};
