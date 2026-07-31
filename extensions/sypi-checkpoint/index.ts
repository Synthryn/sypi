/**
 * sypi-checkpoint — the surface half of the core checkpoint and review
 * subsystems. `core/checkpoint.ts` owns the shadow repo (the project repo is
 * never touched) and `core/review.ts` owns the branch diff; this file owns the
 * tool, the hooks that auto-snapshot, `/undo`, `/review`, and the session
 * entries that map a snapshot back to a point in the conversation.
 *
 * Conversation restore reports the session entry the checkpoint was taken at.
 */
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";
import { mountBoard } from "../../core/tui/board.ts";
import {
  canSnapshot,
  CheckpointStore,
  deriveIntentLabel,
  type SnapshotOutcome,
  validateLabel,
} from "../../core/checkpoint.ts";
import { type CommandRunner, isGitRepo, listBranches } from "../../core/git.ts";
import {
  AGAINST,
  extractTicket,
  parseReviewArgs,
  prepareReview,
  resolveReviewRefs,
  type ReviewRefusal,
  validateTicket,
} from "../../core/review.ts";
import { BRANCH_BOARD_HINT, type BranchBoardResult, createBranchBoard } from "./board.ts";
import { readCheckpointConfig } from "./config.ts";

const ENTRY_TYPE = "sypi.checkpoint";
/** Tools whose successful results auto-snapshot the tree. */
const MUTATING_TOOLS = new Set(["write", "edit", "bash"]);

/** Sentinel tool name gating the ticket cross-check — a name check, not an import. */
const ATLASSIAN_TOOL = "atlassian";

/** Custom-message tag for the model-facing review request (never shown to the user). */
const REVIEW_MESSAGE_TYPE = "sypi.review";

interface CheckpointEntryData {
  commit: string;
  trigger: string;
  entryId?: string;
}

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

/** Last session entry id, if the runtime provides one (test fakes may not). */
function lastEntryId(ctx: ExtensionContext): string | undefined {
  const entries = ctx.sessionManager.getEntries();
  const last: unknown = entries[entries.length - 1];
  if (typeof last !== "object" || last === null) return undefined;
  const id = (last as Record<string, unknown>)["id"];
  return typeof id === "string" ? id : undefined;
}

/** Is sypi-atlassian's `atlassian` tool live? A name check, not an import. */
export function atlassianActive(pi: ExtensionAPI): boolean {
  if (typeof pi.getActiveTools !== "function") return false;
  try {
    return pi.getActiveTools().includes(ATLASSIAN_TOOL);
  } catch {
    return false;
  }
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
      description:
        "op:restore — defaults to both; files reverts the tree, conversation reports the mapped entry",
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

/** Word a core ref refusal for this command, naming how to pass refs by hand. */
function refusalMessage(invocation: string, refusal: ReviewRefusal): string {
  const passOne = `pass one: /${invocation} <base> ${AGAINST} <compare>`;
  switch (refusal.code) {
    case "no-current-branch":
      return `could not determine the current branch — ${passOne}`;
    case "no-default-branch":
      return `no default branch found (looked for origin/HEAD, main, master) — ${passOne}`;
    case "missing-base":
      return `base branch not found: ${refusal.ref}`;
    case "missing-compare":
      return `compare branch not found: ${refusal.ref}`;
  }
}

/**
 * Register `/review` — a READ-ONLY three-dot branch diff (merge-base "PR
 * view" of what `compare` adds over `base`). Defaults: compare = current
 * branch, base = the repo default branch (origin/HEAD, else main/master).
 */
export function registerReviewCommands(pi: ExtensionAPI): void {
  const run: CommandRunner = (command, args) => pi.exec(command, args);

  const runReview = async (
    invocation: string,
    raw: string,
    ctx: ExtensionContext,
  ): Promise<void> => {
    const { cwd } = ctx;
    if (!(await isGitRepo(run, cwd))) {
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
    // No explicit target → open the branch picker (TUI only). Esc cancels.
    if (parsed.compare === undefined && rest.trim() === "" && ctx.mode === "tui" && ctx.hasUI) {
      const { branches, current } = await listBranches(run, cwd);
      if (branches.length > 0) {
        const picked = await mountBoard<BranchBoardResult>(
          ctx,
          (done) => createBranchBoard(branches, current, getSelectListTheme(), done),
          { height: "centered", title: "Review a branch", legend: () => [BRANCH_BOARD_HINT] },
        );
        if (picked === undefined) return;
        parsed.compare = picked;
      }
    }
    const resolved = await resolveReviewRefs(run, cwd, parsed);
    if (resolved.kind === "unresolved") {
      ctx.ui.notify(`${invocation}: ${refusalMessage(invocation, resolved.refusal)}`, "error");
      return;
    }
    const prepared = await prepareReview({
      run,
      cwd,
      base: resolved.base,
      compare: resolved.compare,
      reviewDiffLines: readCheckpointConfig(cwd, ctx.isProjectTrusted()).reviewDiffLines,
      ...(ticket !== undefined ? { ticket } : {}),
    });
    if (prepared.kind === "refused") {
      ctx.ui.notify(`${invocation}: ${prepared.reason}`, "error");
      return;
    }
    if (prepared.kind === "empty") {
      ctx.ui.notify(
        `${invocation}: ${prepared.base}...${prepared.compare} — no differences, ` +
          `${prepared.compare} adds nothing over ${prepared.base}`,
        "info",
      );
      return;
    }
    // Feed the diff to the MODEL invisibly (display:false) and let it write the
    // review. The raw diff never enters the transcript — only the review does.
    pi.sendMessage(
      { customType: REVIEW_MESSAGE_TYPE, content: prepared.request, display: false },
      { triggerTurn: true },
    );
    ctx.ui.notify(
      `${invocation}: reviewing ${prepared.base}...${prepared.compare} ` +
        `(what ${prepared.compare} adds over ${prepared.base})`,
      "info",
    );
  };

  pi.registerCommand("review", {
    description:
      "Read-only diff of what a branch adds over another: /review <base> against <compare> " +
      "[ticket:<KEY>] — with Jira connected, ticket:<KEY> also checks the diff against that issue",
    handler: (args: string, ctx: ExtensionContext): Promise<void> => runReview("review", args, ctx),
  });
}

export default function sypiCheckpoint(pi: ExtensionAPI): void {
  const run: CommandRunner = (command, args) => pi.exec(command, args);
  /** One store per cwd: each shadow repo needs its own serialization chain. */
  const stores = new Map<string, CheckpointStore>();
  const storeFor = (ctx: ExtensionContext): CheckpointStore => {
    const existing = stores.get(ctx.cwd);
    if (existing !== undefined) return existing;
    const created = new CheckpointStore(run, ctx.cwd, () => {
      const config = readCheckpointConfig(ctx.cwd, ctx.isProjectTrusted());
      return { listLimit: config.listLimit, execOutputClamp: config.execOutputClamp };
    });
    stores.set(ctx.cwd, created);
    return created;
  };

  /** Shadow commit the current turn began at — the files-only target of `/undo`. */
  let preTurnCommit: string | undefined;

  /** Snapshot, and record the session entry that maps it back to the conversation. */
  const snapshot = async (
    ctx: ExtensionContext,
    trigger: string,
    entryId?: string,
  ): Promise<SnapshotOutcome> => {
    const outcome = await storeFor(ctx).snapshot(trigger);
    if (outcome.kind === "committed") {
      const mappedId = entryId ?? lastEntryId(ctx);
      pi.appendEntry(ENTRY_TYPE, {
        commit: outcome.commit,
        trigger,
        ...(mappedId !== undefined ? { entryId: mappedId } : {}),
      } satisfies CheckpointEntryData);
    }
    return outcome;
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
    if (mapped === undefined) {
      return `conversation: not rewound — no mapping recorded for ${commit.slice(0, 7)}`;
    }
    if (mapped.entryId === undefined) {
      return `conversation: not rewound — checkpoint ${commit.slice(0, 7)} has no entry id`;
    }
    return (
      `conversation: checkpoint ${commit.slice(0, 7)} maps to session entry ${mapped.entryId}; ` +
      "not rewound"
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
      const store = storeFor(ctx);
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
            const target = outcome.kind === "committed" ? outcome.commit : await store.head();
            if (target === undefined) return fail("nothing to bookmark — no checkpoints yet");
            await store.label(name, target);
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
          const rows = await store.list();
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
          const outcome = await store.restoreFile(file);
          if (outcome.kind === "missing") {
            return fail(
              `cannot restore ${file} - not in the last checkpoint or git HEAD - ` +
                "check the path or commit it first",
            );
          }
          return ok(`restored ${file} from ${outcome.source}`, { op: "restore_file" });
        }
        if (params.ref === undefined) return fail("op:restore requires ref");
        const commit = await store.resolveRef(params.ref);
        if (commit === undefined) return fail(`unknown checkpoint ref: ${params.ref}`);
        const mode = params.mode ?? "both";
        const report: string[] = [];
        if (mode === "files" || mode === "both") {
          const files = await store.restoreFiles(commit);
          report.push(`files: restored ${commit.slice(0, 7)} (${files} file(s) changed)`);
        }
        if (mode === "files") report.push("conversation: not rewound");
        if (mode === "conversation" || mode === "both") {
          if (mode === "conversation") report.push("files: not rewound");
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
      preTurnCommit = outcome.kind === "committed" ? outcome.commit : await storeFor(ctx).head();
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
        const files = await storeFor(ctx).restoreFiles(preTurnCommit);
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
