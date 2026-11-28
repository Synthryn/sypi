import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const identity = [
  "-c",
  "user.name=Ada",
  "-c",
  "user.email=ada@example.com",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgsign=false",
];

/** A throwaway git repository; `commit` adds one change and one commit. */
export function makeRepo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-notes-")));
  let serial = 0;
  const git = (...args: string[]) =>
    execFileSync("git", [...identity, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
  const put = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  git("init", "-q", "-b", "main");
  const commit = (subject: string, body = "", date = "2026-03-01T12:00:00Z") => {
    put("log.txt", `change ${++serial}\n`);
    git("add", "-A");
    const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    execFileSync(
      "git",
      [...identity, "commit", "-q", "-m", subject, ...(body ? ["-m", body] : [])],
      {
        cwd: root,
        env,
        stdio: "pipe",
      },
    );
  };
  return { root, git, put, commit, remove: () => rmSync(root, { recursive: true, force: true }) };
}

/** Two releases and some work after them, in the shapes real projects have. */
export function history() {
  const repo = makeRepo();
  repo.commit("chore: scaffold");
  repo.commit("feat(core): first feature");
  repo.git("tag", "v0.1.0");
  repo.commit("fix(api): handle empty input (#4)", "Closes #3");
  repo.commit("feat!: drop the old flag", "BREAKING CHANGE: --old is gone, use --new");
  repo.commit("docs: explain setup");
  repo.commit("refactor: tidy", "", "2026-03-02T12:00:00Z");
  repo.git("tag", "-a", "-m", "release", "v0.2.0");
  repo.commit("feat(ui): dark mode (#9)");
  repo.commit("fix: crash on start");
  repo.commit("update stuff");
  return repo;
}
