import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import { INTERACTIONS, root } from "./declarations.ts";
import { settings } from "./config.ts";
import { git, run, GitError } from "./git.ts";
import { compose, prompt } from "./message.ts";
import { condense } from "./mapreduce.ts";
import { parseStatus, label, isStaged, type Entry } from "./status.ts";
import { commitGroups, readChanges, type Changes } from "./split-apply.ts";
import { mergeUp, move, parsePlan, splitLast, splitPrompt, type Group } from "./split.ts";
import { splitNodes } from "./split-view.ts";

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
  phase: "idle" | "select" | "preview" | "split";
  choices: Choice[];
  /** Staged file lines and totals shown above the message. */
  staged: string;
  message: string;
  /** Tree of the index when the message was proposed; a commit is refused if it moved. */
  tree: string;
  /** The proposed split into several commits, once requested. */
  split?: { changes: Changes; groups: Group[] } | undefined;
}

export class CommitConsumer {
  private readonly contexts = new Map<string, Context>();
  readonly instance: PluginHostInstance;
  private readonly request: Request;
  private readonly view: { registrationId: string; revision: string };
  private readonly workspace: string;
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
      ];
    if (context.phase === "split" && context.split)
      return [
        status,
        ...splitNodes(context.split.changes.units, context.split.groups),
        { kind: "button" as const, nodeId: "commitall", label: "Commit all" },
        { kind: "button" as const, nodeId: "discard", label: "Cancel" },
      ];
    return [status];
  }
  private async publish(occurrenceId: string, scope: PluginHostScope, context: Context) {
    const children = this.nodes(context);
    const required = INTERACTIONS.filter(
      (kind) => kind === "group" || children.some((child) => child.kind === kind),
    );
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
    context.tree = tree.stdout.trim();
    context.phase = "preview";
    context.staged = [
      ...staged.slice(0, 40).map((entry) => `${entry.index}  ${entry.path}`),
      ...(staged.length > 40 ? [`… and ${staged.length - 40} more`] : []),
      shortstat.stdout.trim(),
    ].join("\n");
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
    try {
      const submitted = await this.effect(occurrenceId, {
        kind: "model.submit",
        admission: "read-only",
        role: "commit",
        text: prompt({
          branch: branch.stdout.trim().slice(0, 200) || "(detached)",
          recent: recent.stdout.trim().slice(0, 800) || "(none)",
          stat: stat.stdout.slice(0, commitStatChars),
          patch: summary ?? patch.stdout.slice(0, commitDiffChars),
          cut: summary === undefined && (patch.truncated || patch.stdout.length > commitDiffChars),
          summarized: summary !== undefined,
        }),
      });
      const reply = (submitted as { text?: unknown } | null)?.text;
      if (typeof reply !== "string") throw new Error("the model returned no text");
      context.message = compose(reply);
      context.status =
        "Review the proposed message, edit it if needed, then choose Commit. Nothing is committed until you do.";
    } catch (error) {
      context.status = `No usable message was proposed (${error instanceof Error ? error.message : String(error)}). Write one below, then choose Commit.`;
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
      else if (value.kind === "press" && nodeId === "discard") {
        context.status =
          context.phase === "preview"
            ? "Discarded; nothing was committed. Staged files stay staged."
            : context.phase === "split"
              ? "Cancelled; nothing was committed and the index is unchanged."
              : "Cancelled; nothing was staged.";
        context.phase = "idle";
        context.split = undefined;
      } else if (context.phase === "split" && context.split)
        await this.splitAction(context, params);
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
    // Hooks run as in a normal commit; --no-verify is never passed.
    const ran = await run(this.workspace, ["commit", "--cleanup=whitespace", "-F", "-"], {
      input: `${message}\n`,
      trusted: true,
      timeoutMs: 120_000,
      maxBytes: 16_000,
    });
    if (ran.code !== 0) {
      const output = `${ran.stdout}${ran.stderr}`.trim().slice(0, 4000);
      context.status = `Commit failed; nothing was committed. A repository hook or git refused it:\n${output}\nFix the problem, edit the message if needed, and choose Commit again.`;
      return;
    }
    const head = await run(this.workspace, ["log", "-1", "--format=%h %s"]);
    context.status = `Committed ${head.stdout.trim()}`;
    context.phase = "idle";
  }
}
