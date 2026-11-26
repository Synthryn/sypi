import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { ContributionDelivery, ContributionDescriptor } from "sypi/sdk/contributions";
import { git, run, GitError } from "./git.ts";
import { compose, prompt } from "./message.ts";
import { parseStatus, label, isStaged, type Entry } from "./status.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export const commandHandler = { id: "commit", inputContract: "json-v1", outputContract: "json-v1" };
export const actionHandler = {
  id: "commit-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
const IDLE = "Use /commit to review staged changes and write a commit message.";
// A view's required interactions must be exactly the node kinds it draws, so the registered
// placeholder draws all five and each published phase declares only what it uses.
const INTERACTIONS = ["group", "text", "choice", "input", "button"] as const;
const root = {
  kind: "group" as const,
  nodeId: "panel",
  label: "Commit",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    {
      kind: "choice" as const,
      nodeId: "files",
      label: "Files to stage",
      options: [{ id: "stage", label: "Stage" }],
      selectedId: null,
    },
    {
      kind: "input" as const,
      nodeId: "message",
      label: "Commit message",
      value: "",
      maxBytes: 8192,
    },
    { kind: "button" as const, nodeId: "discard", label: "Cancel" },
  ],
};
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "commit",
    name: "commit",
    description:
      "Propose a Conventional Commit message for the staged changes and commit on approval",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "commit-view",
    viewId: "commit",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: [...INTERACTIONS],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];

const MAX_LISTED = 24;
interface Choice {
  readonly entry: Entry;
  selected: boolean;
}
interface Context {
  viewRevision: string;
  status: string;
  phase: "idle" | "select" | "preview";
  choices: Choice[];
  /** Staged file lines and totals shown above the message. */
  staged: string;
  message: string;
  /** Tree of the index when the message was proposed; a commit is refused if it moved. */
  tree: string;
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
      remainingMs: effect.kind === "model.submit" ? 120000 : 5000,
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
  /** Reads the index, then either offers a stage checklist or proposes a message for the staged diff. */
  async command(occurrenceId: string, scope: PluginHostScope) {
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
      const staged = entries.filter(isStaged);
      if (staged.length === 0) this.offerStaging(context, entries);
      else await this.propose(occurrenceId, context, staged);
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
    context.status = `Nothing is staged. Choose files to stage, then run /commit again for a message.${more > 0 ? ` ${more} more changed files are not listed; stage them with git.` : ""}`;
  }
  private async propose(occurrenceId: string, context: Context, staged: readonly Entry[]) {
    const [stat, patch, branch, recent, shortstat, tree] = await Promise.all([
      git(this.workspace, ["diff", "--cached", "--stat", "--no-ext-diff", "--no-color"], {
        maxBytes: 3000,
      }),
      git(
        this.workspace,
        ["diff", "--cached", "-U2", "--no-ext-diff", "--no-textconv", "--no-color"],
        {
          maxBytes: 8000,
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
    try {
      const submitted = await this.effect(occurrenceId, {
        kind: "model.submit",
        admission: "read-only",
        text: prompt({
          branch: branch.stdout.trim().slice(0, 200) || "(detached)",
          recent: recent.stdout.trim().slice(0, 800) || "(none)",
          stat: stat.stdout.slice(0, 3000),
          patch: patch.stdout.slice(0, 8000),
          cut: patch.truncated,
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
            : "Cancelled; nothing was staged.";
        context.phase = "idle";
      } else if (value.kind === "press" && nodeId === "stage" && context.phase === "select")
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
