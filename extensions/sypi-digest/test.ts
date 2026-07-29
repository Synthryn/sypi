/**
 * sypi-digest tests — real git repos in temp dirs, driven through the fake
 * `pi`/`ctx` harness. The harness `exec` shells the real `git`, so these assert
 * the actual since-last-session mechanism, not a mock of it. All state lands in
 * the harness's temp `PI_CODING_AGENT_DIR`, never the real `~/.pi`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { writeProfile } from "../../core/profile.ts";
import { resetStateCache, writeJsonState } from "../../core/state.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { DEFAULT_DIGEST_CONFIG, readDigestConfig } from "./config.ts";
import digestExtension, {
  digestStatePath,
  formatDigest,
  parseGitLog,
  runDigest,
  type DigestState,
} from "./index.ts";

function gitIn(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

/** A one-commit repo on `main` with deterministic identity + no GPG signing. */
function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "sypi-digest-repo-"));
  gitIn(repo, ["init", "-q", "-b", "main"]);
  gitIn(repo, ["config", "user.email", "test@sypi"]);
  gitIn(repo, ["config", "user.name", "sypi test"]);
  gitIn(repo, ["config", "commit.gpgsign", "false"]);
  gitIn(repo, ["commit", "--allow-empty", "-q", "-m", "root"]);
  return repo;
}

function readState(repo: string): DigestState | undefined {
  const path = digestStatePath(repo);
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf8")) as DigestState;
}

describe("sypi-digest — session-start digest", () => {
  let h: Harness;
  let repo: string;

  beforeEach(() => {
    resetStateCache();
    repo = makeRepo();
    h = createHarness({ cwd: repo });
  });

  it("first run establishes the baseline silently", async () => {
    expect(readState(repo)).toBeUndefined();
    await runDigest(h.pi, h.ctx);
    expect(h.notifications).toHaveLength(0);
    expect(readState(repo)?.lastCommit).toBe(gitIn(repo, ["rev-parse", "HEAD"]));
  });

  it("summarizes commits that landed since the last session", async () => {
    await runDigest(h.pi, h.ctx); // session 1 — baseline, silent
    expect(h.notifications).toHaveLength(0);

    // Between sessions, two commits land (other box pushed, this box pulled).
    gitIn(repo, ["commit", "--allow-empty", "-q", "-m", "feat: thing one"]);
    gitIn(repo, ["commit", "--allow-empty", "-q", "-m", "fix: thing two"]);

    await runDigest(h.pi, h.ctx); // session 2 — recap
    expect(h.notifications).toHaveLength(1);
    const message = h.notifications[0]?.message ?? "";
    expect(message).toContain("2 commits since last session");
    expect(message).toContain("feat: thing one");
    expect(message).toContain("fix: thing two");
    // Re-baselined to the new HEAD, so the same commits never recap twice.
    expect(readState(repo)?.lastCommit).toBe(gitIn(repo, ["rev-parse", "HEAD"]));
  });

  it("stays quiet when HEAD has not moved", async () => {
    await runDigest(h.pi, h.ctx); // baseline
    await runDigest(h.pi, h.ctx); // same HEAD — nothing merged
    expect(h.notifications).toHaveLength(0);
  });

  it("does not recap the same commits on a third session", async () => {
    await runDigest(h.pi, h.ctx);
    gitIn(repo, ["commit", "--allow-empty", "-q", "-m", "feat: once"]);
    await runDigest(h.pi, h.ctx); // recaps "feat: once"
    await runDigest(h.pi, h.ctx); // HEAD unchanged — silent
    expect(h.notifications).toHaveLength(1);
  });

  it("recovers quietly when the stored commit is unknown to git", async () => {
    // A rebased / force-pushed / shallow history: the marker points at a commit
    // git no longer has. The range can't be computed, so re-baseline and stay
    // quiet rather than guess.
    writeJsonState(digestStatePath(repo), {
      lastCommit: "0".repeat(40),
      lastSeenAt: 0,
    } satisfies DigestState);
    await runDigest(h.pi, h.ctx);
    expect(h.notifications).toHaveLength(0);
    expect(readState(repo)?.lastCommit).toBe(gitIn(repo, ["rev-parse", "HEAD"]));
  });

  it("no-ops in a non-git directory", async () => {
    const plain = mkdtempSync(join(tmpdir(), "sypi-digest-plain-"));
    h.cwd = plain;
    await runDigest(h.pi, h.ctx);
    expect(h.notifications).toHaveLength(0);
    expect(existsSync(digestStatePath(plain))).toBe(false);
  });

  it("wires the digest to session_start", async () => {
    await h.load(digestExtension);
    await h.emit("session_start", { type: "session_start" });
    // First-run path proves the hook fired: baseline written, nothing surfaced.
    expect(h.notifications).toHaveLength(0);
    expect(readState(repo)?.lastCommit).toBe(gitIn(repo, ["rev-parse", "HEAD"]));
  });
});

describe("parseGitLog", () => {
  it("parses hash/subject lines and skips blank or malformed ones", () => {
    const out = "abc123\x1ffeat: one\n\ndef456\x1ffix: two\nnosep line\n";
    expect(parseGitLog(out)).toEqual([
      { hash: "abc123", subject: "feat: one" },
      { hash: "def456", subject: "fix: two" },
    ]);
  });
});

describe("formatDigest", () => {
  it("pluralizes the header and collapses the overflow", () => {
    const commits = Array.from({ length: 12 }, (_, i) => ({ hash: `h${i}`, subject: `s${i}` }));
    const message = formatDigest(commits);
    expect(message).toContain("12 commits since last session");
    expect(message).toContain("…and 2 more");
  });

  it("uses the singular for a single commit", () => {
    expect(formatDigest([{ hash: "h", subject: "only" }])).toContain("1 commit since last session");
  });

  it("honors a configured maxShown and subjectMax", () => {
    const commits = Array.from({ length: 5 }, (_, i) => ({
      hash: `h${i}`,
      subject: `subject number ${i}`,
    }));
    const message = formatDigest(commits, { gitTimeoutMs: 2_000, maxShown: 2, subjectMax: 10 });
    expect(message).toContain("…and 3 more");
    expect(message).toContain("subject n…");
    expect(message).not.toContain("subject number 0");
  });
});

describe("readDigestConfig", () => {
  it("reads the digest block off the profile and rejects bad values", () => {
    createHarness();
    writeProfile({ name: "personal", digest: { maxShown: 3, subjectMax: 0 } });
    const config = readDigestConfig(process.cwd());
    expect(config.maxShown).toBe(3);
    expect(config.subjectMax).toBe(DEFAULT_DIGEST_CONFIG.subjectMax);
    expect(config.gitTimeoutMs).toBe(DEFAULT_DIGEST_CONFIG.gitTimeoutMs);
  });
});
