/**
 * jardopi-digest — on `session_start`, recap the commits that landed since the
 * last session on THIS box. The marker is per-machine because `~/.pi` isn't
 * synced, and lives under `~/.pi`, never the repo (L3). The digest is plain
 * `git log` output — zero model tokens, no tool on the model surface (L2).
 */
import { join } from "node:path";
import { Type, type Static } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { projectDir, readJsonState, writeJsonState } from "../../core/index.ts";

const GIT_TIMEOUT_MS = 2_000;
const MAX_SHOWN = 10;
const SUBJECT_MAX = 72;

/** The last-seen marker for one project on this box (`~/.pi`, per L3). */
const DIGEST_STATE_SCHEMA = Type.Object({
  /** Full HEAD sha as of the end of the previous session on this box. */
  lastCommit: Type.String(),
  /** Epoch ms of that session — informational, for future recap windows. */
  lastSeenAt: Type.Number(),
});
export type DigestState = Static<typeof DIGEST_STATE_SCHEMA>;

export interface DigestCommit {
  hash: string;
  subject: string;
}

/** Per-project marker path: `~/.pi/agent/jardopi/digest/<slug>/state.json`. */
export function digestStatePath(cwd: string): string {
  return join(projectDir("digest", cwd), "state.json");
}

/**
 * Current HEAD sha, or undefined when `cwd` is not a git repo / has no commits
 * yet (nothing to ground against). Never throws — a git failure is simply "no
 * digest".
 */
async function gitHead(pi: ExtensionAPI, cwd: string): Promise<string | undefined> {
  try {
    const result = await pi.exec("git", ["-C", cwd, "rev-parse", "HEAD"], {
      timeout: GIT_TIMEOUT_MS,
    });
    if (result.code !== 0) return undefined;
    const head = result.stdout.trim();
    return head === "" ? undefined : head;
  } catch {
    return undefined;
  }
}

/**
 * Commits in `since..HEAD`, most-recent first. Undefined when the range can't be
 * computed (rebase/force-push/shallow clone), so the caller re-baselines rather
 * than guessing. A unit-separator (0x1F) delimits hash from subject.
 */
async function gitLogSince(
  pi: ExtensionAPI,
  cwd: string,
  since: string,
): Promise<DigestCommit[] | undefined> {
  try {
    const result = await pi.exec(
      "git",
      ["-C", cwd, "log", "--pretty=format:%h%x1f%s", `${since}..HEAD`],
      { timeout: GIT_TIMEOUT_MS },
    );
    if (result.code !== 0) return undefined;
    return parseGitLog(result.stdout);
  } catch {
    return undefined;
  }
}

export function parseGitLog(out: string): DigestCommit[] {
  const commits: DigestCommit[] = [];
  for (const line of out.split("\n")) {
    if (line.trim() === "") continue;
    const sep = line.indexOf("\x1f");
    if (sep === -1) continue;
    const hash = line.slice(0, sep).trim();
    const subject = line.slice(sep + 1).trim();
    if (hash === "") continue;
    commits.push({ hash, subject });
  }
  return commits;
}

export function formatDigest(commits: readonly DigestCommit[]): string {
  const count = commits.length;
  const header = `${count} commit${count === 1 ? "" : "s"} since last session:`;
  const shown = commits.slice(0, MAX_SHOWN).map((commit) => {
    const subject =
      commit.subject.length > SUBJECT_MAX
        ? `${commit.subject.slice(0, SUBJECT_MAX - 1)}…`
        : commit.subject;
    return `  • ${subject} (${commit.hash})`;
  });
  const overflow = count > MAX_SHOWN ? [`  …and ${count - MAX_SHOWN} more`] : [];
  return [header, ...shown, ...overflow].join("\n");
}

export async function runDigest(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
  const head = await gitHead(pi, ctx.cwd);
  if (head === undefined) return; // not a git repo / no commits — nothing to ground

  const path = digestStatePath(ctx.cwd);
  const previous = readJsonState(path, DIGEST_STATE_SCHEMA, undefined);

  // First run for this repo on this box: establish the baseline, say nothing.
  if (previous === undefined) {
    writeJsonState(path, { lastCommit: head, lastSeenAt: Date.now() } satisfies DigestState);
    return;
  }

  // HEAD hasn't moved since we last looked — nothing merged. Refresh the
  // timestamp so lastSeenAt tracks the latest session, but stay quiet.
  if (previous.lastCommit === head) {
    writeJsonState(path, { lastCommit: head, lastSeenAt: Date.now() } satisfies DigestState);
    return;
  }

  const commits = await gitLogSince(pi, ctx.cwd, previous.lastCommit);
  // Re-baseline regardless, so a rewritten/rebased history recovers next session.
  writeJsonState(path, { lastCommit: head, lastSeenAt: Date.now() } satisfies DigestState);

  // undefined → stored commit no longer in history; empty → HEAD moved backward
  // (e.g. reset). Either way there is nothing to recap — already re-baselined.
  if (commits === undefined || commits.length === 0) return;

  ctx.ui.notify(formatDigest(commits), "info");
}

export function registerDigest(pi: ExtensionAPI): void {
  let ran = false;
  pi.on("session_start", async (_event, ctx): Promise<void> => {
    if (ran) return; // one Pi session fires session_start once; guard re-entry anyway
    ran = true;
    try {
      await runDigest(pi, ctx);
    } catch {
      // Best-effort: a digest failure never interrupts session start.
    }
  });
}

export default function (pi: ExtensionAPI): void {
  registerDigest(pi);
}
