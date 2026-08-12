/**
 * Surface half of the core checkpoint subsystem.
 *
 * Core owns the shadow repository and automatic snapshots. This file owns the
 * tool, `/undo`, and session entries that map snapshots to conversation points.
 * Snapshots taken here are `manual`. Conversation restore rewinds to the
 * session entry where the checkpoint was taken.
 */
import { Type } from "typebox";
import {
  CHECKPOINT_SESSION_ENTRY_TYPE,
  CheckpointLifecycle,
  findCheckpointSessionEntry,
  isCheckpointSessionEntry,
  lastSessionEntryId,
  validateLabel,
  genericToolCard,
  toolCardRenderers,
  type CheckpointCommandRunner,
  type SnapshotOutcome,
  type ExtensionAPI,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  DEFAULT_CHECKPOINT_CONFIG,
  readCheckpointConfig,
  type CheckpointConfig,
} from "./config.ts";

const ENTRY_TYPE = CHECKPOINT_SESSION_ENTRY_TYPE;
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

export default function sypiCheckpoint(api: ExtensionAPI): void {
  const run: CheckpointCommandRunner = (command, args) => api.exec(command, args);
  const configByCwd = new Map<string, CheckpointConfig>();
  const rememberContext = (ctx: ExtensionContext): void => {
    configByCwd.set(ctx.cwd, readCheckpointConfig(ctx));
  };

  const registrationConfig = (): CheckpointConfig =>
    readCheckpointConfig({
      readScopedSettings:
        typeof api.readRegistrationScopedSettings === "function"
          ? (name) => api.readRegistrationScopedSettings(name)
          : () => undefined,
    });
  const initialConfig = registrationConfig();

  if (typeof api.registerSettingsRow === "function") {
    api.registerSettingsRow({
      id: "extension-checkpoint-list-limit",
      tab: "diagnostics",
      group: "checkpoint recovery",
      label: "checkpoint list size",
      description: "maximum recent snapshots shown by the checkpoint list operation",
      currentValue: () => String(registrationConfig().listLimit),
      values: [...new Set(["10", "20", "50", "100", String(initialConfig.listLimit)])],
      change: (value, ctx): void => {
        const listLimit = Number(value);
        if (!Number.isInteger(listLimit) || listLimit <= 0) return;
        ctx.updateScopedSettings("checkpoint", (current) => ({ ...current, listLimit }));
        rememberContext(ctx);
      },
    });
    api.registerSettingsRow({
      id: "extension-checkpoint-output-clamp",
      tab: "diagnostics",
      group: "checkpoint recovery",
      label: "checkpoint command output",
      description: "maximum characters retained from git command output during recovery",
      currentValue: () => String(registrationConfig().execOutputClamp),
      values: [...new Set(["200", "500", "1000", "2000", String(initialConfig.execOutputClamp)])],
      change: (value, ctx): void => {
        const execOutputClamp = Number(value);
        if (!Number.isInteger(execOutputClamp) || execOutputClamp <= 0) return;
        ctx.updateScopedSettings("checkpoint", (current) => ({ ...current, execOutputClamp }));
        rememberContext(ctx);
      },
    });
  }

  const lifecycle = new CheckpointLifecycle({
    run,
    config: (cwd) => {
      const config = configByCwd.get(cwd) ?? DEFAULT_CHECKPOINT_CONFIG;
      return { listLimit: config.listLimit, execOutputClamp: config.execOutputClamp };
    },
    record: (data) => api.appendEntry(ENTRY_TYPE, data),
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

  api.registerTool({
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
  api.registerCommand("undo", {
    description:
      "revert files to the pre-turn snapshot (files only — does NOT rewind the conversation)",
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
}
