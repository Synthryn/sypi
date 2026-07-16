/**
 * jardopi-checkpoint — shadow-repo snapshots + restore (PLAN ext #10, E1/E2/E3).
 *
 * Snapshots the working tree into a SEPARATE shadow git repo under
 * `jardopi/checkpoints/<slug>/` (git-dir = shadow dir, work-tree = project cwd).
 * The project repo is never touched — no `.git`, no stash, no history noise
 * (L3). Snapshots dedup when the tree is unchanged. Restore reverts files by
 * checking the shadow commit out into the work tree; conversation restore is
 * v1-minimal — it resolves and reports the session entry the checkpoint was
 * taken at (recorded via `pi.appendEntry`), it does not rewind the session.
 */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExecResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import { boardWithSeparator, projectDir } from "../../core/index.ts";
import { type BranchBoardResult, createBranchBoard } from "./board.ts";

const ENTRY_TYPE = "jardopi.checkpoint";
/** Tools whose successful results auto-snapshot the tree. */
const MUTATING_TOOLS = new Set(["write", "edit", "bash"]);
const LIST_LIMIT = 20;

interface CheckpointEntryData {
  commit: string;
  trigger: string;
  entryId?: string;
}

type SnapshotOutcome = { kind: "unchanged" } | { kind: "committed"; commit: string; files: number };

interface CheckpointDetails {
  op: string;
  commit?: string;
}

interface ToolText {
  content: Array<{ type: "text"; text: string }>;
  details: CheckpointDetails | undefined;
  isError?: boolean;
}

function fail(message: string): ToolText {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

function ok(text: string, details: CheckpointDetails): ToolText {
  return { content: [{ type: "text", text }], details };
}

function isCheckpointEntry(entry: unknown): entry is { data: CheckpointEntryData } {
  if (typeof entry !== "object" || entry === null) return false;
  const record = entry as Record<string, unknown>;
  if (record["type"] !== "custom" || record["customType"] !== ENTRY_TYPE) return false;
  const data = record["data"];
  return (
    typeof data === "object" &&
    data !== null &&
    typeof (data as Record<string, unknown>)["commit"] === "string"
  );
}

/** True when cwd is a real directory a shadow repo can shadow. */
function canSnapshot(cwd: string): boolean {
  try {
    return existsSync(cwd) && statSync(cwd).isDirectory();
  } catch {
    return false;
  }
}

/** Last session entry id, if the runtime provides one (test fakes may not). */
function lastEntryId(ctx: ExtensionContext): string | undefined {
  const entries = ctx.sessionManager.getEntries();
  const last: unknown = entries[entries.length - 1];
  if (typeof last !== "object" || last === null) return undefined;
  const id = (last as Record<string, unknown>)["id"];
  return typeof id === "string" ? id : undefined;
}

const parameters = Type.Object({
  op: Type.Union([Type.Literal("snapshot"), Type.Literal("list"), Type.Literal("restore")], {
    description:
      "snapshot: commit the working tree to the shadow repo · list: recent checkpoints · " +
      "restore: revert to a checkpoint",
  }),
  mode: Type.Optional(
    Type.Union([Type.Literal("files"), Type.Literal("conversation"), Type.Literal("both")], {
      description: "op:restore — files reverts the tree, conversation reports the mapped entry",
    }),
  ),
  ref: Type.Optional(
    Type.String({ description: "op:restore — shadow commit id or op:list index (0 = newest)" }),
  ),
});

const AGAINST = "against";
/** Cap on how many diff lines are fed to the model per `/review` before truncating. */
const MAX_DIFF_LINES = 400;
/** Custom-message tag for the model-facing review request (never shown to the user). */
const REVIEW_MESSAGE_TYPE = "jardopi.review";

interface ReviewRefs {
  base: string | undefined;
  compare: string | undefined;
}

/**
 * Parse `<base> against <compare>` into ref names. Either side may be omitted:
 * `""` → both default, `"main"` → base only, `"main against feat"` → both,
 * `"against feat"` → compare only, `"main against"` → base only. The `against`
 * keyword is matched case-insensitively as a standalone token.
 */
export function parseReviewArgs(raw: string): ReviewRefs {
  const trimmed = raw.trim();
  if (trimmed === "") return { base: undefined, compare: undefined };
  const tokens = trimmed.split(/\s+/);
  const idx = tokens.findIndex((token) => token.toLowerCase() === AGAINST);
  if (idx === -1) return { base: trimmed, compare: undefined };
  const base = tokens.slice(0, idx).join(" ").trim();
  const compare = tokens
    .slice(idx + 1)
    .join(" ")
    .trim();
  return {
    base: base === "" ? undefined : base,
    compare: compare === "" ? undefined : compare,
  };
}

/** Cap a diff at MAX_DIFF_LINES, appending a note pointing at the full command. */
export function truncateDiff(diff: string, base: string, compare: string): string {
  const lines = diff.split("\n");
  if (lines.length <= MAX_DIFF_LINES) return diff;
  const hidden = lines.length - MAX_DIFF_LINES;
  const shown = lines.slice(0, MAX_DIFF_LINES);
  shown.push(
    `… (${hidden} more line(s) truncated — run \`git diff ${base}...${compare}\` for the full diff)`,
  );
  return shown.join("\n");
}

/**
 * The model-facing review instruction wrapping the diff. Sent with `display:false`
 * so the diff feeds the model but never lands in the visible transcript — only
 * the review the model writes back does.
 */
export function buildReviewRequest(base: string, compare: string, diff: string): string {
  return (
    `Perform a focused code review of the diff below — it is what \`${compare}\` adds over ` +
    `\`${base}\` (three-dot / merge-base view). Report correctness bugs, risky or incomplete ` +
    `changes, and concrete improvements; skip praise and do not restate the diff back to me. ` +
    `If the diff was truncated, run \`git diff ${base}...${compare}\` to read the rest.\n\n${diff}`
  );
}

/**
 * Register `/review` — a READ-ONLY three-dot branch diff (`git diff
 * <base>...<compare>`, the merge-base "PR view" of what `compare` adds over
 * `base`). Every git call here is read-only; nothing touches the repo,
 * working tree, or index. Defaults: compare = current branch, base = the repo
 * default branch (origin/HEAD, else local main/master).
 */
export function registerReviewCommands(pi: ExtensionAPI): void {
  const projectGit = (cwd: string, args: string[]): Promise<ExecResult> =>
    pi.exec("git", ["-C", cwd, ...args]);

  const resolveDefaultBase = async (cwd: string): Promise<string | undefined> => {
    const originHead = await projectGit(cwd, [
      "symbolic-ref",
      "--quiet",
      "refs/remotes/origin/HEAD",
    ]);
    if (originHead.code === 0) {
      const short = originHead.stdout.trim().replace(/^refs\/remotes\//, "");
      if (short !== "") return short;
    }
    for (const name of ["main", "master"]) {
      const verify = await projectGit(cwd, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${name}`,
      ]);
      if (verify.code === 0) return name;
    }
    return undefined;
  };

  const resolveCurrentBranch = async (cwd: string): Promise<string | undefined> => {
    const head = await projectGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (head.code !== 0) return undefined;
    const name = head.stdout.trim();
    return name === "" ? undefined : name;
  };

  const refExists = async (cwd: string, ref: string): Promise<boolean> => {
    const parsed = await projectGit(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return parsed.code === 0;
  };

  /** Local branches, most-recently-committed first, with the current branch hoisted to the front. */
  const listBranches = async (
    cwd: string,
  ): Promise<{ branches: string[]; current: string | undefined }> => {
    const current = await resolveCurrentBranch(cwd);
    const listed = await projectGit(cwd, [
      "branch",
      "--sort=-committerdate",
      "--format=%(refname:short)",
    ]);
    if (listed.code !== 0) return { branches: [], current };
    const names = listed.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("("));
    const branches =
      current !== undefined && names.includes(current)
        ? [current, ...names.filter((name) => name !== current)]
        : names;
    return { branches, current };
  };

  const runReview = async (
    invocation: string,
    raw: string,
    ctx: ExtensionContext,
  ): Promise<void> => {
    const { cwd } = ctx;
    const inside = await projectGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
    if (inside.code !== 0 || inside.stdout.trim() !== "true") {
      ctx.ui.notify(`${invocation}: not a git repository (${cwd})`, "error");
      return;
    }
    const parsed = parseReviewArgs(raw);
    let compare = parsed.compare;
    // No explicit target → open the branch picker (TUI only). Esc cancels.
    if (compare === undefined && raw.trim() === "" && ctx.mode === "tui" && ctx.hasUI) {
      const { branches, current } = await listBranches(cwd);
      if (branches.length > 0) {
        const picked = await ctx.ui.custom<BranchBoardResult>(
          (_tui, _theme, _keybindings, done) =>
            boardWithSeparator(createBranchBoard(branches, current, getSelectListTheme(), done)),
          { overlay: false },
        );
        if (picked === undefined) return;
        compare = picked;
      }
    }
    compare ??= await resolveCurrentBranch(cwd);
    if (compare === undefined) {
      ctx.ui.notify(
        `${invocation}: could not determine the current branch — pass one: ` +
          `/${invocation} <base> against <compare>`,
        "error",
      );
      return;
    }
    const base = parsed.base ?? (await resolveDefaultBase(cwd));
    if (base === undefined) {
      ctx.ui.notify(
        `${invocation}: no default branch found (looked for origin/HEAD, main, master) — ` +
          `pass one: /${invocation} <base> against <compare>`,
        "error",
      );
      return;
    }
    if (!(await refExists(cwd, base))) {
      ctx.ui.notify(`${invocation}: base branch not found: ${base}`, "error");
      return;
    }
    if (!(await refExists(cwd, compare))) {
      ctx.ui.notify(`${invocation}: compare branch not found: ${compare}`, "error");
      return;
    }
    const diff = await projectGit(cwd, ["diff", `${base}...${compare}`]);
    if (diff.code !== 0) {
      const detail = diff.stderr.trim() === "" ? `git exited ${diff.code}` : diff.stderr.trim();
      ctx.ui.notify(`${invocation}: diff failed — ${detail}`, "error");
      return;
    }
    const body = diff.stdout.replace(/\n+$/, "");
    if (body === "") {
      ctx.ui.notify(
        `${invocation}: ${base}...${compare} — no differences, ${compare} adds nothing over ${base}`,
        "info",
      );
      return;
    }
    // Feed the diff to the MODEL invisibly (display:false) and let it write the
    // review. The raw diff never enters the transcript — only the review does.
    pi.sendMessage(
      {
        customType: REVIEW_MESSAGE_TYPE,
        content: buildReviewRequest(base, compare, truncateDiff(body, base, compare)),
        display: false,
      },
      { triggerTurn: true },
    );
    ctx.ui.notify(
      `${invocation}: reviewing ${base}...${compare} (what ${compare} adds over ${base})`,
      "info",
    );
  };

  const makeHandler =
    (invocation: string) =>
    (args: string, ctx: ExtensionContext): Promise<void> =>
      runReview(invocation, args, ctx);

  pi.registerCommand("review", {
    description:
      "Read-only diff of what a branch adds over another: /review <base> against <compare>",
    handler: makeHandler("review"),
  });
}

export default function jardopiCheckpoint(pi: ExtensionAPI): void {
  /** Serializes shadow-repo mutations (parallel tool results share one index). */
  let chain: Promise<unknown> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work);
    chain = next.catch(() => undefined);
    return next;
  };

  /** All shadow-repo git runs: git-dir = shadow dir, work-tree (and -C) = project cwd. */
  const git = (shadow: string, cwd: string, args: string[]): Promise<ExecResult> =>
    pi.exec("git", ["-C", cwd, "--git-dir", shadow, "--work-tree", cwd, ...args]);

  /** Shadow repo path for cwd, `git init`ed on first use. Never creates files in cwd. */
  const ensureShadow = async (cwd: string): Promise<string> => {
    const shadow = projectDir("checkpoints", cwd);
    if (!existsSync(join(shadow, "HEAD"))) {
      const init = await git(shadow, cwd, ["init"]);
      if (init.code !== 0) throw new Error(`shadow git init failed: ${init.stderr.trim()}`);
    }
    return shadow;
  };

  const snapshot = (
    ctx: ExtensionContext,
    trigger: string,
    entryId?: string,
  ): Promise<SnapshotOutcome> =>
    serialize(async (): Promise<SnapshotOutcome> => {
      const shadow = await ensureShadow(ctx.cwd);
      const add = await git(shadow, ctx.cwd, ["add", "-A"]);
      if (add.code !== 0) throw new Error(`shadow add failed: ${add.stderr.trim()}`);
      const status = await git(shadow, ctx.cwd, ["status", "--porcelain"]);
      if (status.stdout.trim() === "") return { kind: "unchanged" };
      const files = status.stdout.trim().split("\n").length;
      const commit = await git(shadow, ctx.cwd, [
        "-c",
        "user.name=jardopi",
        "-c",
        "user.email=jardopi@checkpoint",
        "commit",
        "-m",
        `checkpoint (${trigger})`,
      ]);
      if (commit.code !== 0) throw new Error(`shadow commit failed: ${commit.stderr.trim()}`);
      const head = await git(shadow, ctx.cwd, ["rev-parse", "HEAD"]);
      const id = head.stdout.trim();
      const mappedId = entryId ?? lastEntryId(ctx);
      pi.appendEntry(ENTRY_TYPE, {
        commit: id,
        trigger,
        ...(mappedId !== undefined ? { entryId: mappedId } : {}),
      } satisfies CheckpointEntryData);
      return { kind: "committed", commit: id, files };
    });

  const listCommits = async (ctx: ExtensionContext): Promise<string[]> => {
    const shadow = await ensureShadow(ctx.cwd);
    const log = await git(shadow, ctx.cwd, ["log", "--format=%h%x09%s", `-${LIST_LIMIT}`]);
    if (log.code !== 0) return [];
    return log.stdout.trim() === "" ? [] : log.stdout.trim().split("\n");
  };

  /** Resolves a ref param (list index or commit id) to a full commit hash. */
  const resolveRef = async (ctx: ExtensionContext, ref: string): Promise<string | undefined> => {
    const shadow = await ensureShadow(ctx.cwd);
    if (/^\d+$/.test(ref)) {
      const log = await git(shadow, ctx.cwd, ["log", "--format=%H", `-${LIST_LIMIT}`]);
      if (log.code !== 0) return undefined;
      return log.stdout.trim().split("\n")[Number(ref)];
    }
    const parsed = await git(shadow, ctx.cwd, ["rev-parse", "--verify", `${ref}^{commit}`]);
    return parsed.code === 0 ? parsed.stdout.trim() : undefined;
  };

  const restoreFiles = (ctx: ExtensionContext, commit: string): Promise<number> =>
    serialize(async (): Promise<number> => {
      const shadow = await ensureShadow(ctx.cwd);
      const diff = await git(shadow, ctx.cwd, ["diff", "--name-only", commit]);
      const files = diff.stdout.trim() === "" ? 0 : diff.stdout.trim().split("\n").length;
      const checkout = await git(shadow, ctx.cwd, ["checkout", commit, "--", "."]);
      if (checkout.code !== 0) throw new Error(`shadow checkout failed: ${checkout.stderr.trim()}`);
      return files;
    });

  /**
   * v1 conversation restore: report the session entry the checkpoint maps to.
   * A full rewind would use Pi session navigation; deliberately not done here.
   */
  const conversationReport = (ctx: ExtensionContext, commit: string): string => {
    let mapped: CheckpointEntryData | undefined;
    for (const entry of ctx.sessionManager.getEntries()) {
      if (isCheckpointEntry(entry) && commit.startsWith(entry.data.commit.slice(0, 7))) {
        mapped = entry.data;
      }
    }
    if (mapped === undefined) return `conversation: no mapping recorded for ${commit.slice(0, 7)}`;
    if (mapped.entryId === undefined) {
      return `conversation: checkpoint ${commit.slice(0, 7)} recorded without an entry id`;
    }
    return (
      `conversation: checkpoint ${commit.slice(0, 7)} maps to session entry ${mapped.entryId} ` +
      "(v1 reports the mapping; it does not rewind the session)"
    );
  };

  pi.registerTool({
    name: "checkpoint",
    label: "Checkpoint",
    description:
      "Working-tree snapshots in a shadow git repo (never the project repo). op:snapshot commits " +
      "the tree (dedups when unchanged), op:list shows `index shortid subject`, op:restore with " +
      "mode files|conversation|both and ref (commit id or list index) reverts files and/or " +
      "reports the mapped conversation entry.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        if (params.op === "snapshot") {
          const outcome = await snapshot(ctx, "manual");
          if (outcome.kind === "unchanged") {
            return ok("no changes since last checkpoint", { op: "snapshot" });
          }
          return ok(`checkpoint ${outcome.commit.slice(0, 7)} (${outcome.files} file(s))`, {
            op: "snapshot",
            commit: outcome.commit,
          });
        }
        if (params.op === "list") {
          const lines = await listCommits(ctx);
          if (lines.length === 0) return ok("no checkpoints yet", { op: "list" });
          const listing = lines.map((line, index) => `${index}  ${line.replace("\t", "  ")}`);
          return ok(listing.join("\n"), { op: "list" });
        }
        if (params.mode === undefined) return fail("op:restore requires mode");
        if (params.ref === undefined) return fail("op:restore requires ref");
        const commit = await resolveRef(ctx, params.ref);
        if (commit === undefined) return fail(`unknown checkpoint ref: ${params.ref}`);
        const report: string[] = [];
        if (params.mode === "files" || params.mode === "both") {
          const files = await restoreFiles(ctx, commit);
          report.push(`files: restored ${commit.slice(0, 7)} (${files} file(s) changed)`);
        }
        if (params.mode === "conversation" || params.mode === "both") {
          report.push(conversationReport(ctx, commit));
        }
        return ok(report.join("\n"), { op: "restore", commit });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });

  // Auto-snapshot after successful mutations; dedup makes no-op results free.
  // Never blocks: failures are swallowed (a snapshot is a safety net, not a gate).
  pi.on("tool_result", async (event, ctx): Promise<undefined> => {
    if (event.isError || !MUTATING_TOOLS.has(event.toolName)) return undefined;
    if (!canSnapshot(ctx.cwd)) return undefined;
    try {
      await snapshot(ctx, `tool:${event.toolName}`);
    } catch {
      // Auto-snapshot must never break the tool result chain.
    }
    return undefined;
  });

  // Snapshot before a fork so the pre-fork tree is recoverable; never cancels.
  pi.on("session_before_fork", async (event, ctx): Promise<undefined> => {
    if (!canSnapshot(ctx.cwd)) return undefined;
    try {
      await snapshot(ctx, "fork", event.entryId);
    } catch {
      // Never block the fork.
    }
    return undefined;
  });

  registerReviewCommands(pi);
}
