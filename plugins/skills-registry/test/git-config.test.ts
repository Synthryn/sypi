import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { fetchSkills } from "../src/source.ts";

const root = mkdtempSync(join(tmpdir(), "skills-git-config-"));
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("does not run the user's global git filters on a cloned repository", async () => {
  const repository = join(root, "repository");
  const home = join(root, "home");
  const marker = join(root, "filter-ran");
  mkdirSync(repository);
  mkdirSync(home);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: repository,
      env: { PATH: process.env["PATH"], HOME: repository, GIT_CONFIG_NOSYSTEM: "1" },
    });
  git("init", "-q");
  writeFileSync(join(repository, ".gitattributes"), "*.md filter=probe\n");
  writeFileSync(join(repository, "note.md"), "text\n");
  git("add", ".");
  git("commit", "-qm", "one");
  writeFileSync(join(home, ".gitconfig"), `[filter "probe"]\n\tsmudge = touch ${marker} && cat\n`);
  vi.stubEnv("HOME", home);
  const location = { kind: "git" as const, url: pathToFileURL(repository).href };

  await fetchSkills(location, root);
  expect(existsSync(marker)).toBe(false);
  await fetchSkills(location, root, { gitCredentials: true });
  expect(existsSync(marker)).toBe(true);
});
