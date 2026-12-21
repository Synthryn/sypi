import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import { INTERACTIONS, root } from "./declarations.ts";
import { settings } from "./config.ts";
import { moveToWorktree, repoFor, worktreeCommand } from "./worktree.ts";
import { git, run, GitError } from "./git.ts";
import { compose, prompt } from "./message.ts";
import { condense } from "./mapreduce.ts";
import { parseStatus, label, isStaged, type Entry } from "./status.ts";
import { commitGroups, readChanges, type Changes } from "./split-apply.ts";
import { mergeUp, move, parsePlan, splitLast, splitPrompt, type Group } from "./split.ts";
import { splitNodes } from "./split-view.ts";
import { MAX_FILES, sides, stagingNodes, type Staging } from "./staging-view.ts";
import { operate, parseSelection, readFileDiff, type Operation, type Side } from "./staging.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

const MAX_LISTED = 24;
/** Most diff bytes read when a large diff may be summarized in parts. */
const MAP_READ_BYTES = 160_000;
interface Choice {
  readonly entry: Entry;
  selected: boolean;
}
interface Context {
  viewRevision: string;
  status: string;
  phase: "idle" | "select" | "preview" | "split" | "staging";
  choices: Choice[];
  /** Staged file lines and totals shown above the message. */
  staged: string;
  message: string;
  /** Tree of the index when the message was proposed; a commit is refused if it moved. */
  tree: string;
  /** The proposed split into several commits, once requested. */
  split?: { changes: Changes; groups: Group[] } | undefined;
  /** A worktree the session can follow into, offered as a button after `/wt move`. */
  moveTo?: string | undefined;
  /** The staging screen's state while `phase` is "staging". */
  staging?: Staging | undefined;
}

export class CommitConsumer {
  private readonly contexts = new Map<string, Context>();
  readonly instance: PluginHostInstance;
  private readonly request: Request;
  private readonly view: { registrationId: string; revision: string };
  private workspace: string;
  private readonly base: string;
  constructor(
    instance: PluginHostInstance,
    request: Request,
    view: { registrationId: string; revision: string },
    workspace: string,
  ) {
    this.instance = instance;
    this.request = request;
    this.view = view;
    this.workspace = workspace;
    this.base = workspace;
  }
  private key(scope: PluginHostScope) {
    return JSON.stringify([scope.operationId, scope.runId]);
  }
  private async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs:
        effect.kind === "model.submit" ? 120000 : effect.kind === "model.background" ? 30000 : 5000,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }
  private nodes(context: Context) {
    const status = { kind: "text" as const, nodeId: "status", text: context.status };
    if (context.phase === "select")
      return [
        status,
        ...context.choices.map(({ entry, selected }, index) => ({
          kind: "choice" as const,
          nodeId: `f${index}`,
          label: `${entry.path}  (${label(entry)})`,
          options: [
            { id: "stage", label: "Stage" },
            { id: "skip", label: "Skip" },
          ],
          selectedId: selected ? "stage" : "skip",
        })),
        { kind: "button" as const, nodeId: "stage", label: "Stage selected" },
        { kind: "button" as const, nodeId: "discard", label: "Cancel" },
        { kind: "button" as const, nodeId: "staging", label: "Review changes" },
      ];
    if (context.phase === "preview")
      return [
        status,
        { kind: "text" as const, nodeId: "staged", text: context.staged },
        {
          kind: "input" as const,
          nodeId: "message",
          label: "Commit message",
          value: context.message,
          maxBytes: 8192,
        },
        { kind: "button" as const, nodeId: "commit", label: "Commit" },
        { kind: "button" as const, nodeId: "discard", label: "Discard" },
        { kind: "button" as const, nodeId: "staging", label: "Review changes" },
      ];
    if (context.phase === "split" && context.split)
      return [
        status,
        ...splitNodes(context.split.changes.units, context.split.groups),
        { kind: "button" as const, nodeId: "commitall", label: "Commit all" },
        { kind: "button" as const, nodeId: "discard", label: "Cancel" },
      ];
    if (context.phase === "staging" && context.staging)
      return [
        status,
        {
          kind: "group" as const,
          nodeId: "review",
          label: "Review changes",
          children: stagingNodes(context.staging, context.message),
        },
      ];
    const follow =
      context.moveTo !== undefined && Buffer.byteLength(context.moveTo) <= 200
        ? [
            {
              kind: "button" as const,
              nodeId: `client:cd:${context.moveTo}`,
              label: "Move this session there",
            },
          ]
        : [];
    return [
      status,
      ...follow,
      { kind: "button" as const, nodeId: "staging", label: "Review changes" },
    ];
  }
  private async publish(occurrenceId: string, scope: PluginHostScope, context: Context) {
    const children = this.nodes(context);
    const kinds = new Set<string>(["group"]);
    const visit = (node: { kind: string; children?: unknown[] }): void => {
      kinds.add(node.kind);
      (node.children as (typeof node)[] | undefined)?.forEach(visit);
    };
    children.forEach(visit);
    const required = INTERACTIONS.filter((kind) => kinds.has(kind));
    const delivery: ContributionDelivery = {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: "commit",
          viewRevision: randomUUID(),
        },
        requiredInteractions: required,
        fallback: { kind: "text", text: context.status },
        root: { ...root, children },
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: context.viewRevision,
      delivery,
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    context.viewRevision = revision;
  }
  private async entries(): Promise<Entry[]> {
    const { stdout } = await git(
      this.workspace,
      ["status", "--porcelain=v1", "-z", "--untracked-files=normal"],
      { maxBytes: 1_000_000 },
    );
    return parseStatus(stdout);
  }
  /** Reads the index, then either offers a stage checklist or proposes a message (or, with `split`, several commits). */
  async command(occurrenceId: string, scope: PluginHostScope, split = false) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const key = this.key(scope);
    const context: Context = {
      viewRevision: this.contexts.get(key)?.viewRevision ?? this.view.revision,
      status: "",
      phase: "idle",
      choices: [],
      staged: "",
      message: "",
      tree: "",
    };
    this.contexts.set(key, context);
    try {
      this.workspace = await repoFor(this.base);
      const entries = await this.entries();
      if (entries.some((entry) => entry.conflicted))
        throw new GitError(
          "Resolve the merge conflicts first; /commit does not commit unmerged files.",
        );
      if (split) await this.startSplit(occurrenceId, context);
      else {
        const staged = entries.filter(isStaged);
        if (staged.length === 0) this.offerStaging(context, entries);
        else await this.propose(occurrenceId, context, staged);
      }
    } catch (error) {
      context.phase = "idle";
      context.status = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, context);
    return { status: context.status, phase: context.phase };
  }
  /** `/wt ...`: the answer goes in the same panel as /commit's status line. */
  async worktree(occurrenceId: string, scope: PluginHostScope, input: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const key = this.key(scope);
    const context: Context = {
      viewRevision: this.contexts.get(key)?.viewRevision ?? this.view.revision,
      status: "",
      phase: "idle",
      choices: [],
      staged: "",
      message: "",
      tree: "",
    };
    this.contexts.set(key, context);
    const said = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text;
    try {
      if (said !== undefined && said !== null && (typeof said !== "string" || said.length > 500))
        throw new GitError("Use /wt, /wt new <branch> [base] or /wt rm <branch>.");
      this.workspace = await repoFor(this.base);
      const [verb, branch, ...rest] = (said ?? "").trim().split(/\s+/u);
      if (verb === "move" && branch !== undefined && rest.length === 0) {
        const moved = await moveToWorktree(this.workspace, branch);
        context.status = moved.text;
        context.moveTo = moved.path;
      } else context.status = await worktreeCommand(this.workspace, said ?? "");
    } catch (error) {
      context.status = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, context);
    return { status: context.status.slice(0, 256) };
  }
  private offerStaging(context: Context, entries: readonly Entry[]) {
    const changed = entries.filter((entry) => entry.worktree !== " ");
    if (changed.length === 0) {
      context.status = "Nothing to commit: the working tree is clean.";
      return;
    }
    context.phase = "select";
    context.choices = changed
      .slice(0, MAX_LISTED)
      .map((entry) => ({ entry, selected: entry.worktree !== "?" }));
    const more = changed.length - context.choices.length;
    context.status = `Nothing is staged. Choose files to stage, then run /commit again for a message (or /commit-split for several commits).${more > 0 ? ` ${more} more changed files are not listed; stage them with git.` : ""}`;
  }
  private async propose(occurrenceId: string, context: Context, staged: readonly Entry[]) {
    const drafted = await this.draft(occurrenceId, "model.submit");
    context.tree = drafted.tree;
    context.phase = "preview";
    context.staged = [
      ...staged.slice(0, 40).map((entry) => `${entry.index}  ${entry.path}`),
      ...(staged.length > 40 ? [`… and ${staged.length - 40} more`] : []),
      drafted.shortstat,
    ].join("\n");
    if (drafted.message === undefined)
      context.status = `No usable message was proposed (${drafted.failure}). Write one below, then choose Commit.`;
    else {
      context.message = drafted.message;
      context.status =
        "Review the proposed message, edit it if needed, then choose Commit. Nothing is committed until you do.";
    }
  }
  /**
   * Asks the commit model for a message for the index. `/commit` runs inside the command and may
   * submit a read-only turn; the staging screen has only a view action, which can ask in the background.
   */
  private async draft(occurrenceId: string, via: "model.submit" | "model.background") {
    const { commitDiffChars, commitStatChars, commitMapReduce, commitMapReduceChars } = settings();
    const [stat, patch, branch, recent, shortstat, tree] = await Promise.all([
      git(this.workspace, ["diff", "--cached", "--stat", "--no-ext-diff", "--no-color"], {
        maxBytes: commitStatChars,
      }),
      git(
        this.workspace,
        ["diff", "--cached", "-U2", "--no-ext-diff", "--no-textconv", "--no-color"],
        {
          maxBytes: commitMapReduce ? MAP_READ_BYTES : commitDiffChars,
        },
      ),
      run(this.workspace, ["branch", "--show-current"]),
      run(this.workspace, ["log", "-n5", "--format=%s"]),
      git(this.workspace, ["diff", "--cached", "--shortstat"]),
      git(this.workspace, ["write-tree"]),
    ]);
    const summary = commitMapReduce
      ? await condense(patch.stdout, commitMapReduceChars, async (text) => {
          const answer = await this.effect(occurrenceId, {
            kind: "model.background",
            text,
            role: "commit",
            maxOutputTokens: 200,
          });
          const said = (answer as { text?: unknown } | null)?.text;
          if (typeof said !== "string") throw new Error("the model returned no text");
          return said;
        })
      : undefined;
    const text = prompt({
      branch: branch.stdout.trim().slice(0, 200) || "(detached)",
      recent: recent.stdout.trim().slice(0, 800) || "(none)",
      stat: stat.stdout.slice(0, commitStatChars),
      patch: summary ?? patch.stdout.slice(0, commitDiffChars),
      cut: summary === undefined && (patch.truncated || patch.stdout.length > commitDiffChars),
      summarized: summary !== undefined,
    });
    const base = { tree: tree.stdout.trim(), shortstat: shortstat.stdout.trim() };
    try {
      const submitted = await this.effect(
        occurrenceId,
        via === "model.submit"
          ? { kind: "model.submit", admission: "read-only", role: "commit", text }
          : { kind: "model.background", role: "commit", text, maxOutputTokens: 400 },
      );
      const reply = (submitted as { text?: unknown } | null)?.text;
      if (typeof reply !== "string") throw new Error("the model returned no text");
      return { ...base, message: compose(reply), failure: undefined };
    } catch (error) {
      return {
        ...base,
        message: undefined,
        failure: error instanceof Error ? error.message : String(error),
      };
    }
  }
  /** The approval: only Commit writes history, and only for the index that was previewed. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const context = this.contexts.get(this.key(params.scope));
    if (!context || params.scope.profileId !== this.instance.profileId)
      throw new Error("Open /commit first");
    const { nodeId, value } = params;
    try {
      if (value.kind === "choice" && context.phase === "select" && /^f\d+$/u.test(nodeId)) {
        const choice = context.choices[Number(nodeId.slice(1))];
        if (!choice) throw new Error("Unknown file");
        choice.selected = value.optionId === "stage";
      } else if (value.kind === "input" && context.phase === "preview" && nodeId === "message")
        context.message = value.text;
      else if (value.kind === "press" && nodeId === "staging" && context.phase !== "split") {
        if (context.phase !== "staging") await this.openStaging(context);
      } else if (value.kind === "press" && nodeId === "discard") {
        context.status =
          context.phase === "preview"
            ? "Discarded; nothing was committed. Staged files stay staged."
            : context.phase === "split"
              ? "Cancelled; nothing was committed and the index is unchanged."
              : "Cancelled; nothing was staged.";
        context.phase = "idle";
        context.split = undefined;
      } else if (context.phase === "staging") await this.stagingAction(context, params);
      else if (context.phase === "split" && context.split) await this.splitAction(context, params);
      else if (value.kind === "press" && nodeId === "stage" && context.phase === "select")
        await this.stage(context);
      else if (value.kind === "press" && nodeId === "commit" && context.phase === "preview")
        await this.commit(context);
      else throw new Error("Unsupported commit action");
    } catch (error) {
      context.status = error instanceof Error ? error.message : String(error);
    }
    await this.publish(params.occurrenceId, params.scope, context);
    return { status: context.status, phase: context.phase };
  }
  private async stage(context: Context) {
    const paths = context.choices
      .filter((choice) => choice.selected)
      .map((choice) => choice.entry.path);
    if (paths.length === 0) throw new Error("Select at least one file to stage.");
    await git(this.workspace, ["add", "--", ...paths], { timeoutMs: 60_000 });
    context.status = `Staged ${paths.length} ${paths.length === 1 ? "file" : "files"}. Run /commit again to write the message.`;
    context.phase = "idle";
    context.choices = [];
  }
  private async startSplit(occurrenceId: string, context: Context) {
    const changes = await readChanges(this.workspace);
    if (changes.units.length < 2)
      throw new Error("Only one change to commit; use Commit instead of splitting.");
    const [branch, recent] = await Promise.all([
      run(this.workspace, ["branch", "--show-current"]),
      run(this.workspace, ["log", "-n5", "--format=%s"]),
    ]);
    const submitted = await this.effect(occurrenceId, {
      kind: "model.submit",
      admission: "read-only",
      role: "commit",
      text: splitPrompt(
        changes.units,
        branch.stdout.trim().slice(0, 200) || "(detached)",
        recent.stdout.trim().slice(0, 800) || "(none)",
      ),
    });
    const reply = (submitted as { text?: unknown } | null)?.text;
    if (typeof reply !== "string") throw new Error("the model returned no text");
    const groups = (() => {
      try {
        return parsePlan(changes.units, reply);
      } catch (error) {
        throw new Error(
          `No usable split was proposed (${error instanceof Error ? error.message : String(error)}).`,
          { cause: error },
        );
      }
    })();
    context.split = { changes, groups };
    context.phase = "split";
    context.status = `${groups.length} commits proposed from ${changes.units.length} changes. Review, edit or reorder them, then choose Commit all. Nothing is committed until you do.`;
  }
  private async splitAction(
    context: Context,
    { nodeId, value }: PluginHostMethodMap["plugin.view.action"]["params"],
  ) {
    const { changes, groups } = context.split ?? { changes: { units: [], digest: "" }, groups: [] };
    const at = Number(nodeId.slice(1));
    const group = groups[at];
    if (value.kind === "input" && /^m\d+$/u.test(nodeId) && group) group.message = value.text;
    else if (value.kind === "choice" && /^a\d+$/u.test(nodeId) && group) {
      if (value.optionId === "toggle") group.open = !group.open;
      else if (value.optionId === "up" && at > 0) move(groups, at, -1);
      else if (value.optionId === "down" && at < groups.length - 1) move(groups, at, 1);
      else if (value.optionId === "merge" && at > 0) mergeUp(groups, at);
      else if (value.optionId === "split") splitLast(groups, at);
      else throw new Error("Unsupported commit action");
      context.status = `${groups.length} ${groups.length === 1 ? "commit" : "commits"} proposed. Review, edit or reorder them, then choose Commit all. Nothing is committed until you do.`;
    } else if (value.kind === "press" && nodeId === "commitall") {
      const done = await commitGroups(this.workspace, changes, groups);
      context.status = `Committed ${done.length} ${done.length === 1 ? "commit" : "commits"}:\n${done.join("\n")}`;
      context.phase = "idle";
      context.split = undefined;
    } else throw new Error("Unsupported commit action");
  }
  private async commit(context: Context) {
    const message = context.message.trim();
    if (message === "") throw new Error("Write a commit message first.");
    const tree = await git(this.workspace, ["write-tree"]);
    if (tree.stdout.trim() !== context.tree) {
      context.phase = "idle";
      throw new Error("The staged changes changed after the preview; run /commit again.");
    }
    await this.write(message, context);
  }
  /** Runs `git commit` for the index. Hooks run as in a normal commit; `--no-verify` is never passed. */
  private async write(message: string, context: Context): Promise<boolean> {
    const ran = await run(this.workspace, ["commit", "--cleanup=whitespace", "-F", "-"], {
      input: `${message.trim()}\n`,
      trusted: true,
      timeoutMs: 120_000,
      maxBytes: 16_000,
    });
    if (ran.code !== 0) {
      const output = `${ran.stdout}${ran.stderr}`.trim().slice(0, 4000);
      context.status = `Commit failed; nothing was committed. A repository hook or git refused it:\n${output}\nFix the problem, edit the message if needed, and choose Commit again.`;
      return false;
    }
    const head = await run(this.workspace, ["log", "-1", "--format=%h %s"]);
    context.status = `Committed ${head.stdout.trim()}`;
    context.phase = "idle";
    return true;
  }
  /** Lists the changed files and opens the staging screen on the first one. */
  private async openStaging(context: Context) {
    context.staging = undefined;
    context.message = "";
    await this.refreshStaging(context);
    if (context.phase !== "staging") return;
    context.status =
      "Stage, unstage or discard whole hunks, or pick lines first. Nothing is committed until you choose Commit.";
  }
  /** Re-reads git and redraws the screen on `wanted` (or the file and side already open). */
  private async refreshStaging(context: Context, wanted?: { path: string; side: Side }) {
    const all = await this.entries();
    if (all.some((entry) => entry.conflicted))
      throw new GitError(
        "Resolve the merge conflicts first; staging does not handle unmerged files.",
      );
    const changed = all.filter((entry) => sides(entry).length > 0);
    const staged = all.filter(isStaged).length;
    const old = context.staging;
    const listed = changed.slice(0, MAX_FILES);
    if (listed.length === 0) {
      context.phase = "idle";
      context.staging = undefined;
      context.status = "Nothing to stage or commit: the working tree is clean.";
      return;
    }
    const path = wanted?.path ?? old?.entries[old.at]?.path;
    const found = listed.findIndex((entry) => entry.path === path);
    const at = found >= 0 ? found : Math.min(old?.at ?? 0, listed.length - 1);
    const entry = listed[at];
    if (!entry) throw new Error("Unknown file");
    const available = sides(entry);
    const want = wanted?.side ?? (found >= 0 ? old?.side : undefined);
    const side = want && available.includes(want) ? want : (available[0] ?? "unstaged");
    const diff = await readFileDiff(this.workspace, entry, side);
    const same = old !== undefined && found >= 0 && old.side === side;
    const pages = Math.max(1, Math.ceil(diff.hunks.length / settings().stagingHunksPerPage));
    context.phase = "staging";
    context.staging = {
      entries: listed,
      more: changed.length - listed.length,
      at,
      side,
      page: same ? Math.min(old.page, pages - 1) : 0,
      view: old?.view ?? settings().stagingView,
      diff,
      picking: new Map(),
      staged,
    };
  }
  private async stagingAction(
    context: Context,
    { nodeId, value, occurrenceId }: PluginHostMethodMap["plugin.view.action"]["params"],
  ) {
    const s = context.staging;
    if (!s) throw new Error("Open the staging screen first");
    if (nodeId !== "confirm" && nodeId !== "message") s.confirm = undefined;
    const entry = s.entries[s.at];
    if (value.kind === "choice" && nodeId === "file") {
      const next = s.entries[Number(value.optionId)];
      if (!next) throw new Error("Unknown file");
      await this.refreshStaging(context, { path: next.path, side: sides(next)[0] ?? "unstaged" });
    } else if (value.kind === "choice" && nodeId === "side") {
      if (!entry || (value.optionId !== "staged" && value.optionId !== "unstaged"))
        throw new Error("Unknown side");
      if (!sides(entry).includes(value.optionId))
        throw new GitError(`${entry.path} has no ${value.optionId} changes.`);
      await this.refreshStaging(context, { path: entry.path, side: value.optionId });
    } else if (value.kind === "choice" && nodeId === "view") {
      if (value.optionId !== "split" && value.optionId !== "inline" && value.optionId !== "hunks")
        throw new Error("Unknown view");
      s.view = value.optionId;
    } else if (value.kind === "choice" && nodeId === "w") {
      await this.applyStaging(context, s.side === "staged" ? "unstage" : "stage", 0, "");
    } else if (value.kind === "choice" && /^a\d+$/u.test(nodeId)) {
      const hunk = Number(nodeId.slice(1));
      const given = s.diff.hunks[hunk];
      if (!given) throw new Error("Unknown hunk");
      if (value.optionId === "pick") {
        if (s.picking.has(hunk)) s.picking.delete(hunk);
        else s.picking.set(hunk, "");
      } else if (value.optionId === "apply")
        await this.applyStaging(
          context,
          s.side === "staged" ? "unstage" : "stage",
          hunk,
          s.picking.get(hunk) ?? "",
        );
      else if (value.optionId === "discard" && s.side === "unstaged") {
        const lines = s.picking.get(hunk) ?? "";
        parseSelection(lines, given.changed);
        s.confirm = { hunk, lines };
        context.status = "Confirm the discard below; nothing is changed until you do.";
      } else throw new Error("Unsupported staging action");
    } else if (value.kind === "input" && /^l\d+$/u.test(nodeId)) {
      const hunk = Number(nodeId.slice(1));
      if (s.picking.has(hunk)) s.picking.set(hunk, value.text);
    } else if (value.kind === "input" && nodeId === "message") context.message = value.text;
    else if (value.kind === "press" && nodeId === "prev") s.page = Math.max(0, s.page - 1);
    else if (value.kind === "press" && nodeId === "next")
      s.page = Math.min(
        s.page + 1,
        Math.ceil(s.diff.hunks.length / settings().stagingHunksPerPage) - 1,
      );
    else if (value.kind === "press" && nodeId === "keep")
      context.status = "Kept; nothing was discarded.";
    else if (value.kind === "press" && nodeId === "confirm") {
      if (!s.confirm) throw new Error("Nothing to confirm");
      await this.applyStaging(context, "discard", s.confirm.hunk, s.confirm.lines);
    } else if (value.kind === "press" && nodeId === "back") {
      context.phase = "idle";
      context.staging = undefined;
      context.status =
        "Left the staging screen. Staged changes stay staged; nothing was committed.";
    } else if (value.kind === "press" && nodeId === "commit")
      await this.commitStaged(occurrenceId, context);
    else throw new Error("Unsupported staging action");
  }
  /** Applies one operation to the chosen lines (`lines`; empty is the whole hunk) after checking the change is still the one shown. */
  private async applyStaging(context: Context, operation: Operation, hunk: number, lines: string) {
    const s = context.staging;
    const entry = s?.entries[s.at];
    if (!s || !entry) throw new Error("Open the staging screen first");
    const fresh = await readFileDiff(this.workspace, entry, s.side);
    if (fresh.text !== s.diff.text) {
      await this.refreshStaging(context);
      context.status =
        "The file changed since it was shown, so nothing was applied. Check it and try again.";
      return;
    }
    const given = fresh.hunks[hunk];
    const picked = lines.trim() !== "" && given ? parseSelection(lines, given.changed) : undefined;
    await operate(this.workspace, fresh, operation, hunk, picked);
    const what = fresh.whole
      ? `the file ${fresh.path}`
      : picked
        ? `${picked.size} selected ${picked.size === 1 ? "line" : "lines"} of hunk ${hunk + 1} in ${fresh.path}`
        : `hunk ${hunk + 1} in ${fresh.path}`;
    await this.refreshStaging(context);
    if (context.phase === "staging")
      context.status = `${{ stage: "Staged", unstage: "Unstaged", discard: "Discarded" }[operation]} ${what}.`;
  }
  /** Commits the index; with an empty message the commit model writes one first, shown for edit. */
  private async commitStaged(occurrenceId: string, context: Context) {
    const staged = (await this.entries()).filter(isStaged);
    if (staged.length === 0) throw new GitError("Nothing is staged. Stage hunks or lines first.");
    if (context.message.trim() === "") {
      const drafted = await this.draft(occurrenceId, "model.background");
      if (drafted.message === undefined)
        throw new Error(
          `No usable message was proposed (${drafted.failure}). Write one in the box, then choose Commit.`,
        );
      context.message = drafted.message;
      context.status =
        "Review the written message, edit it if needed, then choose Commit. Nothing is committed until you do.";
      return;
    }
    if (await this.write(context.message, context)) context.staging = undefined;
  }
}
