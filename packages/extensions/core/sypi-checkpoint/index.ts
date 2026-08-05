/**
 * sypi-checkpoint — the surface half of the core checkpoint and review
 * subsystems. Package core owns the shadow repo (the project repo is never
 * touched) and the branch diff; this file owns the
 * tool, the hooks that auto-snapshot, `/undo`, `/review`, and the session
 * entries that map a snapshot back to a point in the conversation.
 *
 * Conversation restore rewinds to the session entry the checkpoint was taken at.
 */
import { Type } from "typebox";
import {
  CHECKPOINT_SESSION_ENTRY_TYPE,
  CheckpointLifecycle,
  AGAINST,
  extractTicket,
  findCheckpointSessionEntry,
  isCheckpointSessionEntry,
  ReviewWorkspaceComponent,
  lastSessionEntryId,
  parseReviewArgs,
  prepareReview,
  resolveReviewRefs,
  validateLabel,
  validateTicket,
  genericToolCard,
  toolCardRenderers,
  type CheckpointCommandRunner,
  type SnapshotOutcome,
  type ReviewCommandRunner,
  type ReviewRefusal,
  type ReviewBranch,
  type ReviewDiffOverview,
  type ReviewFileStat,
  type ReviewWorkspaceResult,
  type ExtensionAPI,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { Component } from "@synthryn/sypi-tui";
import {
  DEFAULT_CHECKPOINT_CONFIG,
  readCheckpointConfig,
  type CheckpointConfig,
} from "./config.ts";

const ENTRY_TYPE = CHECKPOINT_SESSION_ENTRY_TYPE;
/** Sentinel tool name gating the ticket cross-check — a name check, not an import. */
const ATLASSIAN_TOOL = "atlassian";

/** Custom-message tag for the model-facing review request (never shown to the user). */
const REVIEW_MESSAGE_TYPE = "sypi.review";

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

function stringArg(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

async function isGitRepo(run: ReviewCommandRunner, cwd: string): Promise<boolean> {
  const result = await run("git", ["-C", cwd, "rev-parse", "--is-inside-work-tree"]);
  return result.code === 0 && result.stdout.trim() === "true";
}

async function listBranches(
  run: ReviewCommandRunner,
  cwd: string,
  defaultRef: string | undefined,
): Promise<{ readonly branches: ReviewBranch[]; readonly current: string | undefined }> {
  const head = await run("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"]);
  const current = head.code === 0 && head.stdout.trim() !== "" ? head.stdout.trim() : undefined;
  const listed = await run("git", [
    "-C",
    cwd,
    "branch",
    "--sort=-committerdate",
    "--format=%(refname:short)",
  ]);
  if (listed.code !== 0) return { branches: [], current };
  const names = listed.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("("));
  return {
    current,
    branches: names.map((ref) => ({ ref, current: ref === current, default: ref === defaultRef })),
  };
}

function parseNumstat(output: string): readonly ReviewFileStat[] {
  const files: ReviewFileStat[] = [];
  for (const line of output.split("\n")) {
    const [additions, deletions, path] = line.split("\t");
    if (path === undefined || additions === undefined || deletions === undefined) continue;
    files.push({
      path,
      additions: /^\d+$/.test(additions) ? Number(additions) : 0,
      deletions: /^\d+$/.test(deletions) ? Number(deletions) : 0,
    });
  }
  return files;
}

async function reviewOverview(
  run: ReviewCommandRunner,
  cwd: string,
  destination: string,
  source: string,
): Promise<ReviewDiffOverview> {
  const result = await run("git", ["-C", cwd, "diff", "--numstat", `${destination}...${source}`]);
  return { files: result.code === 0 ? parseNumstat(result.stdout) : [], capped: result.code !== 0 };
}

async function mountReviewWorkspace(
  ctx: ExtensionContext,
  run: ReviewCommandRunner,
  cwd: string,
  branches: readonly ReviewBranch[],
  overview: ReviewDiffOverview,
  ticketAvailable: boolean,
): Promise<ReviewWorkspaceResult | undefined> {
  const build = (
    done: (value: ReviewWorkspaceResult | undefined) => void,
    requestRender: () => void,
  ): Component =>
    new ReviewWorkspaceComponent({
      branches,
      overview,
      loadOverview: (destination, source) => reviewOverview(run, cwd, destination, source),
      requestRender,
      ticketCapability: {
        trustedProject: ctx.isProjectTrusted(),
        integrationAvailable: ticketAvailable,
      },
      theme: {
        accent: (text) => ctx.ui.theme.fg("accent", text),
        muted: (text) => ctx.ui.theme.fg("muted", text),
        selected: (text) => ctx.ui.theme.fg("accent", text),
        added: (text) => ctx.ui.theme.fg("success", text),
        removed: (text) => ctx.ui.theme.fg("error", text),
        warning: (text) => ctx.ui.theme.fg("warning", text),
      },
      onDone: done,
    });
  if (typeof ctx.ui.runBoard === "function") {
    const result = await ctx.ui.runBoard({
      factory: (tui, _theme, _keybindings, done) => build(done, () => tui.requestRender()),
      frame: {
        title: "Review branches",
        size: "fullscreen",
        legend: () => ["tab focus · type filter · enter review · q/esc close"],
        cancelValue: (): undefined => undefined,
      },
      dialog: async (): Promise<ReviewWorkspaceResult | undefined> => undefined,
      headless: (): undefined => undefined,
    });
    return result.value;
  }
  return ctx.ui.custom(
    (tui, _theme, _keybindings, done) => build(done, () => tui.requestRender()),
    { overlay: true },
  );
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

/** Request a host-owned rewind to this checkpoint's recorded conversation point. */
async function restoreConversation(ctx: ExtensionContext, commit: string): Promise<string> {
  const mapped = findCheckpointSessionEntry(ctx.sessionManager.getEntries(), commit);
  if (mapped === undefined) {
    return `conversation: not rewound — no mapping recorded for ${commit.slice(0, 7)}`;
  }
  if (mapped.entryId === undefined) {
    return `conversation: not rewound — checkpoint ${commit.slice(0, 7)} has no entry id`;
  }
  if (ctx.rewindConversation === undefined) {
    return `conversation: not rewound — conversation restore is unavailable in this runtime`;
  }
  const result = await ctx.rewindConversation(mapped.entryId);
  return result.cancelled
    ? `conversation: not rewound — restore of ${commit.slice(0, 7)} was cancelled`
    : `conversation: rewound to checkpoint ${commit.slice(0, 7)} at session entry ${mapped.entryId}`;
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
        "op:restore — defaults to both; files reverts the tree, conversation rewinds to its mapped entry",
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
  const run: ReviewCommandRunner = (command, args) => pi.exec(command, args);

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
    let reviewRefs = parseReviewArgs(rest);
    // Multiple refs but no "against" keyword → the whole string would be parsed
    // as one (invalid) base ref, producing a confusing "branch not found" error.
    // Catch it up front with a clear hint instead.
    const rawTokens = rest
      .trim()
      .split(/\s+/)
      .filter((token) => token !== "");
    if (reviewRefs.compare === undefined && rawTokens.length >= 2) {
      ctx.ui.notify(
        `${invocation}: multiple refs need the "${AGAINST}" keyword — did you mean: ` +
          `/${invocation} ${rawTokens[0]} ${AGAINST} ${rawTokens.slice(1).join(" ")}?`,
        "error",
      );
      return;
    }
    // No explicit target → choose both ends in the fullscreen workspace. Esc cancels.
    if (reviewRefs.compare === undefined && rest.trim() === "" && ctx.mode === "tui" && ctx.hasUI) {
      const defaults = await resolveReviewRefs(run, cwd, reviewRefs);
      const defaultRef = defaults.kind === "resolved" ? defaults.base : undefined;
      const { branches } = await listBranches(run, cwd, defaultRef);
      if (branches.length > 0) {
        const destination = defaults.kind === "resolved" ? defaults.base : undefined;
        const source = defaults.kind === "resolved" ? defaults.compare : undefined;
        const overview =
          destination === undefined || source === undefined
            ? { files: [], capped: false }
            : await reviewOverview(run, cwd, destination, source);
        const picked = await mountReviewWorkspace(
          ctx,
          run,
          cwd,
          branches,
          overview,
          atlassianActive(pi),
        );
        if (picked === undefined) return;
        reviewRefs = { base: picked.destination, compare: picked.source };
        ticket = picked.ticket;
      }
    }
    const resolved = await resolveReviewRefs(run, cwd, reviewRefs);
    if (resolved.kind === "unresolved") {
      ctx.ui.notify(`${invocation}: ${refusalMessage(invocation, resolved.refusal)}`, "error");
      return;
    }
    const prepared = await prepareReview({
      run,
      cwd,
      base: resolved.base,
      compare: resolved.compare,
      reviewDiffLines: readCheckpointConfig(ctx).reviewDiffLines,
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
  const run: CheckpointCommandRunner = (command, args) => pi.exec(command, args);
  const projectTrustByCwd = new Map<string, boolean>();
  const configByCwd = new Map<string, CheckpointConfig>();
  const rememberContext = (ctx: ExtensionContext): CheckpointConfig => {
    const config = readCheckpointConfig(ctx);
    configByCwd.set(ctx.cwd, config);
    projectTrustByCwd.set(ctx.cwd, ctx.isProjectTrusted());
    return config;
  };
  const lifecycle = new CheckpointLifecycle({
    run,
    config: (cwd) => {
      const config = configByCwd.get(cwd) ?? DEFAULT_CHECKPOINT_CONFIG;
      return { listLimit: config.listLimit, execOutputClamp: config.execOutputClamp };
    },
    record: (data) => pi.appendEntry(ENTRY_TYPE, data),
  });
  const storeFor = (ctx: ExtensionContext) => {
    rememberContext(ctx);
    return lifecycle.storeFor(ctx.cwd);
  };

  /** Snapshot, and record the session entry that maps it back to the conversation. */
  const snapshot = async (
    ctx: ExtensionContext,
    trigger: string,
    entryId?: string,
  ): Promise<SnapshotOutcome> => {
    rememberContext(ctx);
    const mappedId = entryId ?? lastSessionEntryId(ctx.sessionManager.getEntries());
    const outcome = await lifecycle.snapshot({
      cwd: ctx.cwd,
      trigger,
      ...(mappedId === undefined ? {} : { entryId: mappedId }),
    });
    if (outcome === undefined) throw new Error("checkpoint: working tree unavailable");
    return outcome;
  };

  pi.registerTool({
    ...toolCardRenderers(
      "checkpoint",
      genericToolCard({ target: (a) => stringArg(a, "op") ?? "" }),
    ),
    name: "checkpoint",
    label: "Checkpoint",
    description:
      "Working-tree snapshots in a shadow git repo (never the project repo). op:snapshot commits " +
      "the tree (dedups when unchanged) and takes an optional label to bookmark it, op:list shows " +
      "`index shortid intent-label @bookmarks` newest first, op:restore with mode " +
      "files|conversation|both and ref (commit id, list index, or bookmark name) reverts files " +
      "and/or rewinds to the mapped conversation entry, op:restore_file with file reverts a single " +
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
          report.push(await restoreConversation(ctx, commit));
        }
        return ok(report.join("\n"), { op: "restore", commit });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });

  // `/undo` — HONEST files-only revert to the pre-turn snapshot. It restores the
  // working tree via the same shadow checkout as op:restore; it does NOT rewind
  // the conversation, and the notification says so plainly.
  pi.registerCommand("undo", {
    description:
      "Revert files to the pre-turn snapshot (files only — does NOT rewind the conversation)",
    handler: async (_args: string, ctx: ExtensionContext): Promise<void> => {
      let preTurnCommit: string | undefined;
      for (const entry of ctx.sessionManager.getEntries().toReversed()) {
        if (isCheckpointSessionEntry(entry) && entry.data.trigger === "turn start") {
          preTurnCommit = entry.data.commit;
          break;
        }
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
