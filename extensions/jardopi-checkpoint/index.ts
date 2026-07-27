/**
 * jardopi-checkpoint — shadow-repo snapshots + restore.
 * Snapshots the working tree into a SEPARATE shadow git repo under
 * `jardopi/checkpoints/<slug>/` (git-dir = shadow dir, work-tree = project cwd);
 * the project repo is never touched. Conversation restore is v1-minimal: it
 * reports the session entry the checkpoint was taken at, it does not rewind.
 */
import { existsSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { Type } from "typebox";
import type { ExecResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import { Input } from "@earendil-works/pi-tui";
import {
  genericToolCard,
  mountBoard,
  projectDir,
  strArg,
  toolCardRenderers,
} from "../../core/index.ts";
import { BRANCH_BOARD_HINT, type BranchBoardResult, createBranchBoard } from "./board.ts";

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

/** Outcome of op:restore_file: which read-only source supplied the reverted content, or none. */
type RestoreFileOutcome = { kind: "restored"; source: "checkpoint" | "HEAD" } | { kind: "missing" };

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

/**
 * A human-readable action label for the op that triggered an auto-snapshot, so
 * the list reads as an action timeline: `<tool> <op>` when the tool carries an
 * `op` param ("ast_edit apply"), else just the tool name ("write", "bash").
 */
export function deriveIntentLabel(toolName: string, input: Record<string, unknown>): string {
  const op = input["op"];
  return typeof op === "string" && op.trim() !== "" ? `${toolName} ${op.trim()}` : toolName;
}

/** Reject bookmark names git can't use as a ref; returns an error message or undefined when valid. */
export function validateLabel(label: string): string | undefined {
  const trimmed = label.trim();
  if (trimmed === "") return "label cannot be empty";
  if (/\s/.test(trimmed))
    return "label cannot contain whitespace — use dashes (e.g. before-refactor)";
  // Must start with a letter, then [A-Za-z0-9._/-]. Rejects a purely-numeric
  // label (resolveRef would read it as a list-index and restore the WRONG
  // commit) and any git-invalid ref char / leading dash (tag creation would
  // fail only after the snapshot was already committed).
  if (!/^[A-Za-z][A-Za-z0-9._/-]*$/.test(trimmed))
    return "label must start with a letter and use only letters, digits, . _ / -";
  return undefined;
}

interface CheckpointRow {
  shortid: string;
  subject: string;
  labels: string[];
}

/** Parse one `%h\t%s\t%D` log line, pulling bookmark (tag) names out of the ref decorations. */
export function parseCheckpointRow(line: string): CheckpointRow {
  const [shortid = "", subject = "", refs = ""] = line.split("\t");
  const labels = refs
    .split(",")
    .map((ref) => ref.trim())
    .filter((ref) => ref.startsWith("tag: "))
    .map((ref) => ref.slice("tag: ".length));
  return { shortid, subject, labels };
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("snapshot"),
      Type.Literal("list"),
      Type.Literal("restore"),
      Type.Literal("restore_file"),
    ],
    {
      description:
        "snapshot: commit the working tree to the shadow repo · list: recent checkpoints · " +
        "restore: revert the tree to a checkpoint · restore_file: revert one file to its last " +
        "checkpoint (or git HEAD) using read-only git — works when stash/checkout are blocked",
    },
  ),
  mode: Type.Optional(
    Type.Union([Type.Literal("files"), Type.Literal("conversation"), Type.Literal("both")], {
      description: "op:restore — files reverts the tree, conversation reports the mapped entry",
    }),
  ),
  ref: Type.Optional(
    Type.String({ description: "op:restore — shadow commit id or op:list index (0 = newest)" }),
  ),
  label: Type.Optional(
    Type.String({
      description:
        "op:snapshot — attach a movable named bookmark to the snapshot, " +
        "navigable later as op:restore ref:<label>",
    }),
  ),
  file: Type.Optional(
    Type.String({
      description:
        "op:restore_file — path to the file to revert to its last checkpoint content " +
        "(falling back to git HEAD when no checkpoint holds it)",
    }),
  ),
});

const AGAINST = "against";
/** `/review` token gating a Jira ticket cross-check, e.g. `ticket:PROJ-123`. */
const TICKET_PREFIX = "ticket:";
/** Sentinel tool name gating the ticket cross-check — a name check, not an import. */
const ATLASSIAN_TOOL = "atlassian";
/** Total line budget for the model-facing `/review` diff, allocated across files. */
const DIFF_LINE_BUDGET = 400;
/** Floor per file: the `diff --git`/index/`---`/`+++` header always survives truncation. */
const SECTION_MIN_LINES = 4;
/** Custom-message tag for the model-facing review request (never shown to the user). */
const REVIEW_MESSAGE_TYPE = "jardopi.review";

interface ReviewRefs {
  base: string | undefined;
  compare: string | undefined;
}

interface TicketExtraction {
  ticket: string | undefined;
  rest: string;
}

/**
 * Pull an optional `ticket:<KEY>` token out of the raw `/review` args
 * (matched case-insensitively, anywhere in the string) so the remaining
 * text can still be parsed as `<base> against <compare>`.
 */
export function extractTicket(raw: string): TicketExtraction {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .filter((token) => token !== "");
  const index = tokens.findIndex((token) => token.toLowerCase().startsWith(TICKET_PREFIX));
  if (index === -1) return { ticket: undefined, rest: raw };
  const ticket = tokens[index]?.slice(TICKET_PREFIX.length);
  tokens.splice(index, 1);
  return { ticket, rest: tokens.join(" ") };
}

/** Reject a `ticket:` value that isn't shaped like a Jira issue key (`PROJ-123`). */
export function validateTicket(ticket: string): string | undefined {
  const trimmed = ticket.trim();
  if (trimmed === "") return "ticket cannot be empty — use ticket:<KEY>, e.g. ticket:PROJ-123";
  if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(trimmed))
    return `ticket must look like a Jira key (e.g. PROJ-123) — got "${trimmed}"`;
  return undefined;
}

/** Is jardopi-atlassian's `atlassian` tool live? A name check, not an import. */
export function atlassianActive(pi: ExtensionAPI): boolean {
  if (typeof pi.getActiveTools !== "function") return false;
  try {
    return pi.getActiveTools().includes(ATLASSIAN_TOOL);
  } catch {
    return false;
  }
}

/**
 * Parse `<base> against <compare>` into ref names. Either side may be omitted
 * (`"main"` → base only, `"against feat"` → compare only); `against` is
 * matched case-insensitively as a standalone token.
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

interface DiffSection {
  /** Post-image path from the `diff --git a/<old> b/<new>` line, when parseable. */
  path: string | undefined;
  lines: string[];
}

function splitDiffSections(diff: string): DiffSection[] {
  const sections: DiffSection[] = [];
  let current: DiffSection | undefined;
  for (const line of diff.split("\n")) {
    const match = /^diff --git a\/.* b\/(.*)$/.exec(line);
    if (match !== null || current === undefined) {
      current = { path: match?.[1], lines: [] };
      sections.push(current);
    }
    current.lines.push(line);
  }
  return sections;
}

/**
 * Fit a diff into DIFF_LINE_BUDGET lines, water-filling smallest-file-first:
 * small files stay whole, large ones truncate with a per-file fetch hint.
 * Every file's header always survives, even if that overruns the budget.
 */
export function budgetDiff(diff: string, base: string, compare: string): string {
  if (diff.split("\n").length <= DIFF_LINE_BUDGET) return diff;
  const sections = splitDiffSections(diff);
  const shownBySection = new Map<DiffSection, string[]>();
  const order = sections.toSorted((a, b) => a.lines.length - b.lines.length);
  let remaining = DIFF_LINE_BUDGET;
  let left = order.length;
  for (const section of order) {
    const share = Math.max(Math.floor(remaining / left), SECTION_MIN_LINES);
    left -= 1;
    if (section.lines.length <= share) {
      shownBySection.set(section, section.lines);
      remaining = Math.max(remaining - section.lines.length, 0);
      continue;
    }
    const shown = section.lines.slice(0, share);
    const hidden = section.lines.length - share;
    const scope = section.path === undefined ? "" : ` -- ${section.path}`;
    shown.push(
      `… (${hidden} line(s) hidden — run \`git diff ${base}...${compare}${scope}\` for this file's full diff)`,
    );
    shownBySection.set(section, shown);
    remaining = Math.max(remaining - shown.length, 0);
  }
  return sections
    .map((section) => (shownBySection.get(section) ?? section.lines).join("\n"))
    .join("\n");
}

/**
 * The model-facing review instruction wrapping the diff. Sent with `display:false`
 * so the diff feeds the model but never lands in the visible transcript — only
 * the review the model writes back does.
 */
export function buildReviewRequest(
  base: string,
  compare: string,
  diff: string,
  ticket?: string,
): string {
  const ticketInstruction =
    ticket === undefined
      ? ""
      : ` The author says this addresses Jira ticket ${ticket} — call the \`atlassian\` tool ` +
        `(op:get_issue, key:${ticket}) to fetch its summary, description, and acceptance ` +
        `criteria, then check whether the diff actually satisfies what the ticket asks for and ` +
        `call out any gaps or scope mismatch.`;
  return (
    `Perform a focused code review of the diff below — it is what \`${compare}\` adds over ` +
    `\`${base}\` (three-dot / merge-base view).${ticketInstruction} Report correctness bugs, ` +
    `risky or incomplete changes, and concrete improvements; skip praise and do not restate the ` +
    `diff back to me. Every changed file appears below, but a large file may be cut short with a ` +
    `"hidden" note — before reviewing such a file, run \`git diff ${base}...${compare} -- <path>\` ` +
    `to read it in full.\n\n${diff}`
  );
}

/**
 * Register `/review` — a READ-ONLY three-dot branch diff (merge-base "PR
 * view" of what `compare` adds over `base`). Defaults: compare = current
 * branch, base = the repo default branch (origin/HEAD, else main/master).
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
    const { ticket: rawTicket, rest } = extractTicket(raw);
    let ticket: string | undefined;
    if (rawTicket !== undefined) {
      const invalid = validateTicket(rawTicket);
      if (invalid !== undefined) {
        ctx.ui.notify(`${invocation}: ${invalid}`, "error");
        return;
      }
      if (!atlassianActive(pi)) {
        ctx.ui.notify(
          `${invocation}: ticket lookup needs Jira connected - run /atlassian to log in first`,
          "error",
        );
        return;
      }
      ticket = rawTicket.trim().toUpperCase();
    }
    const parsed = parseReviewArgs(rest);
    // Multiple refs but no "against" keyword → the whole string would be parsed
    // as one (invalid) base ref, producing a confusing "branch not found" error.
    // Catch it up front with a clear hint instead.
    const rawTokens = rest
      .trim()
      .split(/\s+/)
      .filter((token) => token !== "");
    if (parsed.compare === undefined && rawTokens.length >= 2) {
      ctx.ui.notify(
        `${invocation}: multiple refs need the "${AGAINST}" keyword — did you mean: ` +
          `/${invocation} ${rawTokens[0]} ${AGAINST} ${rawTokens.slice(1).join(" ")}?`,
        "error",
      );
      return;
    }
    let compare = parsed.compare;
    let base = parsed.base;
    // Interactive flow: no explicit args → pick base, then source (TUI only)
    if (rest.trim() === "" && ctx.mode === "tui" && ctx.hasUI) {
      const { branches, current } = await listBranches(cwd);
      if (branches.length === 0) {
        ctx.ui.notify(`${invocation}: no branches found`, "error");
        return;
      }
      // 1. Pick base branch (the branch to review against)
      const pickedBase = await mountBoard<BranchBoardResult>(
        ctx,
        (done) => createBranchBoard(branches, undefined, getSelectListTheme(), done),
        { height: "centered", title: "Review: base branch", legend: () => [BRANCH_BOARD_HINT] },
      );
      if (pickedBase === undefined) return;
      base = pickedBase;
      // 2. Pick source branch (the branch being reviewed)
      const pickedCompare = await mountBoard<BranchBoardResult>(
        ctx,
        (done) => createBranchBoard(branches, current, getSelectListTheme(), done),
        { height: "centered", title: "Review: source branch", legend: () => [BRANCH_BOARD_HINT] },
      );
      if (pickedCompare === undefined) return;
      compare = pickedCompare;
      // 3. Ticket input (if atlassian active)
      if (atlassianActive(pi)) {
        const pickedTicket = await centeredTicketInput(ctx);
        if (pickedTicket === undefined) return;
        const invalid = validateTicket(pickedTicket);
        if (invalid !== undefined) {
          ctx.ui.notify(`${invocation}: ${invalid}`, "error");
          return;
        }
        ticket = pickedTicket.trim().toUpperCase();
      }
    } else {
      // Original fallback: single picker for compare, then resolve defaults
      if (compare === undefined && rest.trim() === "" && ctx.mode === "tui" && ctx.hasUI) {
        const { branches, current } = await listBranches(cwd);
        if (branches.length > 0) {
          const picked = await mountBoard<BranchBoardResult>(
            ctx,
            (done) => createBranchBoard(branches, current, getSelectListTheme(), done),
            { height: "centered", title: "Review a branch", legend: () => [BRANCH_BOARD_HINT] },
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
      base ??= await resolveDefaultBase(cwd);
      if (base === undefined) {
        ctx.ui.notify(
          `${invocation}: no default branch found (looked for origin/HEAD, main, master) — ` +
            `pass one: /${invocation} <base> against <compare>`,
          "error",
        );
        return;
      }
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
        content: buildReviewRequest(base, compare, budgetDiff(body, base, compare), ticket),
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
      "Read-only diff of what a branch adds over another: /review <base> against <compare> " +
      "[ticket:<KEY>] — with Jira connected, ticket:<KEY> also checks the diff against that issue",
    handler: makeHandler("review"),
  });
}

/** Max chars of stdout/stderr kept in a shadow-git failure message. */
/**
 * A centered input board for entering a Jira ticket key.
 * Enter submits, Esc/q cancels (returns undefined).
 */
function centeredTicketInput(ctx: ExtensionContext): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done) => {
      const input = new Input();
      input.focused = true;
      input.onSubmit = (value): void => done(value);
      input.onEscape = (): void => done(undefined);
      return {
        render: (width): string[] => input.render(width),
        invalidate: (): void => input.invalidate(),
        handleInput: (data): void => input.handleInput(data === "q" ? "\x1b" : data),
      };
    },
    {
      height: "centered",
      title: "Review: ticket",
      legend: () => ["enter submit · q/esc cancel"],
    },
  );
}

const EXEC_OUTPUT_CLAMP = 500;

/** Substring git prints (usually to stderr, version-dependent) when `add -A`
 * stages a nested repo's `.git` boundary as a gitlink. */
const EMBEDDED_REPO_MARKER = "embedded git repositor";

/**
 * checkpoint cannot snapshot a workspace root: the shadow repo's `git add -A`
 * trips over nested `.git` directories and stages them as gitlinks, which
 * then fails to commit cleanly. Rather than commit a misleading partial
 * snapshot, checkpoint refuses outright.
 */
const NESTED_REPO_MESSAGE =
  "checkpoint: cannot snapshot - this directory contains nested git repositories " +
  "(a workspace root, not a single repo) - start jardopi inside an individual repo " +
  "to enable checkpoints";

/** Trim and clamp exec output to a sane length for an error message. */
function clampOutput(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > EXEC_OUTPUT_CLAMP ? `${trimmed.slice(0, EXEC_OUTPUT_CLAMP)}…` : trimmed;
}

/**
 * Format a failed shadow-git step into a message that is never empty: the
 * failing subcommand, its exit code, and both stdout and stderr (trimmed,
 * clamped) — `git add`/`git commit` warnings such as "adding embedded git
 * repository" often land on stdout, not stderr, so either stream alone can
 * be misleading or blank.
 */
export function shadowGitError(subcommand: string, result: ExecResult): Error {
  const stdout = clampOutput(result.stdout);
  const stderr = clampOutput(result.stderr);
  return new Error(
    `shadow ${subcommand} failed (exit ${result.code}, ` +
      `stdout: ${stdout === "" ? "(empty)" : stdout}, ` +
      `stderr: ${stderr === "" ? "(empty)" : stderr})`,
  );
}

/** True when a shadow `git add -A` warned about staging a nested repo as a gitlink. */
export function hasEmbeddedRepoWarning(add: ExecResult): boolean {
  return `${add.stdout}\n${add.stderr}`.toLowerCase().includes(EMBEDDED_REPO_MARKER);
}

/**
 * True when `git status --porcelain=v2` output lists a gitlink-mode (160000)
 * entry — the fallback signal for when `advice.addEmbeddedRepo` is configured
 * off and `git add -A` prints no warning text at all.
 */
export function hasGitlinkEntries(porcelainV2: string): boolean {
  return porcelainV2.split("\n").some((line) => / 160000 /.test(line));
}

export default function jardopiCheckpoint(pi: ExtensionAPI): void {
  /** Serializes shadow-repo mutations (parallel tool results share one index). */
  let chain: Promise<unknown> = Promise.resolve();
  /** Shadow commit the current turn began at — the files-only target of `/undo`. */
  let preTurnCommit: string | undefined;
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
      if (init.code !== 0) throw shadowGitError("init", init);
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
      if (add.code !== 0) throw shadowGitError("add -A", add);
      const status = await git(shadow, ctx.cwd, ["status", "--porcelain=v2"]);
      if (hasEmbeddedRepoWarning(add) || hasGitlinkEntries(status.stdout)) {
        throw new Error(NESTED_REPO_MESSAGE);
      }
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
      if (commit.code !== 0) throw shadowGitError("commit", commit);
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

  const listCheckpoints = async (ctx: ExtensionContext): Promise<CheckpointRow[]> => {
    const shadow = await ensureShadow(ctx.cwd);
    // %D carries the ref decorations (bookmark tags) so the list can show them.
    const log = await git(shadow, ctx.cwd, ["log", "--format=%h%x09%s%x09%D", `-${LIST_LIMIT}`]);
    if (log.code !== 0 || log.stdout.trim() === "") return [];
    return log.stdout
      .trim()
      .split("\n")
      .map((line) => parseCheckpointRow(line));
  };

  /** Shadow HEAD commit hash, or undefined when the repo has no commits yet. */
  const headCommit = async (ctx: ExtensionContext): Promise<string | undefined> => {
    const shadow = await ensureShadow(ctx.cwd);
    const head = await git(shadow, ctx.cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    return head.code === 0 && head.stdout.trim() !== "" ? head.stdout.trim() : undefined;
  };

  /** Point a movable named bookmark (git tag) at a commit; `-f` moves an existing one. */
  const applyLabel = (ctx: ExtensionContext, label: string, commit: string): Promise<void> =>
    serialize(async (): Promise<void> => {
      const shadow = await ensureShadow(ctx.cwd);
      const tag = await git(shadow, ctx.cwd, ["tag", "-f", label, commit]);
      if (tag.code !== 0) throw shadowGitError("tag", tag);
    });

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
      if (checkout.code !== 0) throw shadowGitError("checkout", checkout);
      return files;
    });

  /**
   * Revert a single file using ONLY read-only git (`git show`) plus a direct
   * write — never `stash`/`checkout`/`reset` — so it works under deny policies
   * that block mutating git. Prefers the file's content at the last checkpoint
   * (shadow HEAD); falls back to the project repo's `git HEAD`. The HEAD lookup
   * runs from the file's own directory so it resolves inside a nested repo even
   * when the session cwd is a parent-of-repos workspace root.
   */
  const restoreFile = async (ctx: ExtensionContext, file: string): Promise<RestoreFileOutcome> => {
    const abs = isAbsolute(file) ? file : join(ctx.cwd, file);
    const rel = relative(ctx.cwd, abs);
    const shadow = await ensureShadow(ctx.cwd);
    const head = await git(shadow, ctx.cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.code === 0 && head.stdout.trim() !== "" && !rel.startsWith("..")) {
      const show = await git(shadow, ctx.cwd, ["show", `HEAD:${rel}`]);
      if (show.code === 0) {
        writeFileSync(abs, show.stdout);
        return { kind: "restored", source: "checkpoint" };
      }
    }
    // `HEAD:./<name>` resolves relative to the -C directory, so running git from
    // the file's own dir finds the enclosing (possibly nested) repo.
    const showHead = await pi.exec("git", ["-C", dirname(abs), "show", `HEAD:./${basename(abs)}`]);
    if (showHead.code === 0) {
      writeFileSync(abs, showHead.stdout);
      return { kind: "restored", source: "HEAD" };
    }
    return { kind: "missing" };
  };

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
    ...toolCardRenderers("checkpoint", genericToolCard({ target: (a) => strArg(a, "op") ?? "" })),
    name: "checkpoint",
    label: "Checkpoint",
    description:
      "Working-tree snapshots in a shadow git repo (never the project repo). op:snapshot commits " +
      "the tree (dedups when unchanged) and takes an optional label to bookmark it, op:list shows " +
      "`index shortid intent-label @bookmarks` newest first, op:restore with mode " +
      "files|conversation|both and ref (commit id, list index, or bookmark name) reverts files " +
      "and/or reports the mapped conversation entry, op:restore_file with file reverts a single " +
      "file to its last checkpoint (or git HEAD) using read-only git only — the recovery path " +
      "when stash/checkout/reset are permission-blocked.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        if (params.op === "snapshot") {
          if (params.label !== undefined) {
            const invalid = validateLabel(params.label);
            if (invalid !== undefined) return fail(invalid);
          }
          const outcome = await snapshot(ctx, "manual");
          let bookmark = "";
          if (params.label !== undefined) {
            const name = params.label.trim();
            const target = outcome.kind === "committed" ? outcome.commit : await headCommit(ctx);
            if (target === undefined) return fail("nothing to bookmark — no checkpoints yet");
            await applyLabel(ctx, name, target);
            bookmark = ` @${name}`;
          }
          if (outcome.kind === "unchanged") {
            return ok(`no changes since last checkpoint${bookmark}`, { op: "snapshot" });
          }
          return ok(
            `checkpoint ${outcome.commit.slice(0, 7)} (${outcome.files} file(s))${bookmark}`,
            { op: "snapshot", commit: outcome.commit },
          );
        }
        if (params.op === "list") {
          const rows = await listCheckpoints(ctx);
          if (rows.length === 0) return ok("no checkpoints yet", { op: "list" });
          const listing = rows.map((row, index) => {
            const bookmarks = row.labels.length > 0 ? `  @${row.labels.join(" @")}` : "";
            return `${index}  ${row.shortid}  ${row.subject}${bookmarks}`;
          });
          return ok(listing.join("\n"), { op: "list" });
        }
        if (params.op === "restore_file") {
          const file = params.file?.trim();
          if (file === undefined || file === "") return fail("op:restore_file requires file");
          const outcome = await restoreFile(ctx, file);
          if (outcome.kind === "missing") {
            return fail(
              `cannot restore ${file} - not in the last checkpoint or git HEAD - ` +
                "check the path or commit it first",
            );
          }
          return ok(`restored ${file} from ${outcome.source}`, { op: "restore_file" });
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
  // The trigger is an auto-derived intent label so the list reads as an action
  // timeline. Never blocks: failures are swallowed (a safety net, not a gate).
  pi.on("tool_result", async (event, ctx): Promise<undefined> => {
    if (event.isError || !MUTATING_TOOLS.has(event.toolName)) return undefined;
    if (!canSnapshot(ctx.cwd)) return undefined;
    try {
      await snapshot(ctx, deriveIntentLabel(event.toolName, event.input));
    } catch {
      // Auto-snapshot must never break the tool result chain.
    }
    return undefined;
  });

  // Snapshot the tree as each turn begins and remember that commit — the honest,
  // files-only target of `/undo`. Dedup keeps it quiet when nothing has drifted.
  pi.on("turn_start", async (_event, ctx): Promise<undefined> => {
    if (!canSnapshot(ctx.cwd)) return undefined;
    try {
      const outcome = await snapshot(ctx, "turn start");
      preTurnCommit = outcome.kind === "committed" ? outcome.commit : await headCommit(ctx);
    } catch {
      // A snapshot is a safety net, never a gate on the turn.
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

  // `/undo` — HONEST files-only revert to the pre-turn snapshot. It restores the
  // working tree via the same shadow checkout as op:restore; it does NOT rewind
  // the conversation, and the notification says so plainly.
  pi.registerCommand("undo", {
    description:
      "Revert files to the pre-turn snapshot (files only — does NOT rewind the conversation)",
    handler: async (_args: string, ctx: ExtensionContext): Promise<void> => {
      if (!canSnapshot(ctx.cwd)) {
        ctx.ui.notify("undo: nothing to revert (no working tree)", "error");
        return;
      }
      if (preTurnCommit === undefined) {
        ctx.ui.notify("undo: no pre-turn snapshot yet — nothing to revert", "info");
        return;
      }
      try {
        const files = await restoreFiles(ctx, preTurnCommit);
        ctx.ui.notify(
          `undo: reverted files to pre-turn ${preTurnCommit.slice(0, 7)} ` +
            `(${files} file(s) changed) — conversation not rewound`,
          "info",
        );
      } catch (error) {
        ctx.ui.notify(`undo: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    },
  });

  registerReviewCommands(pi);
}
