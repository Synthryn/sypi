import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import { digest, MAX_WRITE, place, readChangelog, unifiedDiff } from "./changelog.ts";
import { suggestBump, type Commit } from "./commits.ts";
import { configuration, type Configuration } from "./config.ts";
import { root } from "./declarations.ts";
import {
  countsLine,
  entriesOf,
  render,
  titleOf,
  type Entry,
  type Polish,
  type Title,
} from "./notes.ts";
import { interactionsOf, panelChildren, RANGE_BYTES, type View } from "./panel.ts";
import { parsePolish, polishTask, selection } from "./polish.ts";
import { readCommits, resolveRange, type Range } from "./range.ts";
import type { Bump } from "./semver.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

interface Drafted {
  readonly range: Range;
  readonly commits: readonly Commit[];
  readonly entries: readonly Entry[];
  readonly truncated: boolean;
  readonly bump: Bump;
  readonly title: Title;
}

interface Context {
  viewRevision: string;
  status: string;
  /** The text after `/release-notes`, or typed into the range box. */
  argument: string;
  config: Configuration;
  drafted?: Drafted | undefined;
  polish?: Polish | undefined;
  /** Digest of the changelog as the last preview read it (null = no file); Write is refused when it differs. */
  previewed: string | null;
}

const MIN_REQUEST_MS = 20_000;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const BUMP_WHY: Readonly<Record<Bump, string>> = {
  major: "breaking changes",
  minor: "new features",
  patch: "fixes",
  none: "no feature, fix or breaking change",
};

export class NotesConsumer {
  private readonly contexts = new Map<string, Context>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    private readonly today: () => string = () => new Date().toISOString().slice(0, 10),
  ) {}

  private key = (scope: PluginHostScope) => JSON.stringify([scope.operationId, scope.runId]);

  private async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    return configuration(captured.configuration);
  }

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs = 5000) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs,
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

  /** What the panel shows now, and the host write that would put the notes into the changelog. */
  private compose(context: Context): { view: View; write?: PluginHostEffectSpec | undefined } {
    const { config, drafted } = context;
    const base = {
      status: context.status,
      range: context.argument,
      changelog: config.changelogPath,
      polished: context.polish !== undefined,
    };
    if (!drafted)
      return {
        view: {
          ...base,
          facts: [],
          markdown: "",
          preview: "No draft.",
          canWrite: false,
          canPolish: false,
        },
      };
    const markdown = render(drafted.entries, drafted.title, context.polish, config);
    const facts = [
      `${drafted.range.label}: ${drafted.commits.length} commit${drafted.commits.length === 1 ? "" : "s"} (${countsLine(drafted.commits)})${drafted.truncated ? `; only the newest ${config.maxCommits} were read` : ""}`,
      drafted.range.toTag
        ? `Notes for the tagged release ${drafted.range.toTag.version.text}.`
        : `Version: ${versionFact(drafted)}`,
    ];
    const common = { ...base, facts, markdown, canPolish: drafted.entries.length > 0 };
    let preview: string;
    let write: PluginHostEffectSpec | undefined;
    try {
      const file = readChangelog(this.workspace, config.changelogPath);
      context.previewed = file.text === undefined ? null : digest(file.text);
      const placed = place(file.text ?? "", markdown);
      const diff = unifiedDiff(config.changelogPath, file.text, placed.next, config.contextLines);
      if (diff === "") preview = `${config.changelogPath} already holds these notes.`;
      else if (Buffer.byteLength(placed.newText) > MAX_WRITE)
        preview = `${diff}\n\nThis is too much text for one write; narrow the range or list fewer commit types.`;
      else {
        preview = diff;
        write = {
          kind: "workspace.write",
          path: file.path,
          expectedDigest: context.previewed,
          ...(placed.oldText === undefined ? {} : { oldText: placed.oldText }),
          newText: placed.newText,
        };
      }
    } catch (error) {
      preview = message(error);
    }
    return { view: { ...common, preview, canWrite: write !== undefined }, write };
  }

  private async publish(occurrenceId: string, scope: PluginHostScope, context: Context) {
    const children = panelChildren(this.compose(context).view);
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
          viewId: "release-notes",
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: context.status.slice(0, 1000) },
        root: { ...root, children } as never,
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

  /** `/release-notes [from..to]`: reads the history, groups it, optionally polishes it, shows the draft. */
  async command(
    occurrenceId: string,
    scope: PluginHostScope,
    argument: string,
    remainingMs: number,
  ) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const key = this.key(scope);
    const context: Context = {
      viewRevision: this.contexts.get(key)?.viewRevision ?? this.view.revision,
      status: "",
      argument: argument.trim(),
      config,
      previewed: null,
    };
    this.contexts.set(key, context);
    await this.generate(occurrenceId, scope, context, remainingMs);
    await this.publish(occurrenceId, scope, context);
    return { status: context.status, entries: context.drafted?.entries.length ?? 0 };
  }

  private async generate(
    occurrenceId: string,
    scope: PluginHostScope,
    context: Context,
    remainingMs: number,
  ) {
    const { config } = context;
    context.polish = undefined;
    context.drafted = undefined;
    try {
      const range = await resolveRange(this.workspace, context.argument, config);
      const read = await readCommits(this.workspace, range, config);
      const bump = suggestBump(read.commits, range.base, config);
      context.drafted = {
        range,
        commits: read.commits,
        entries: entriesOf(read.commits, config),
        truncated: read.truncated,
        bump,
        title: titleOf(range, bump, config, this.today()),
      };
    } catch (error) {
      context.status = message(error);
      return;
    }
    const count = context.drafted.entries.length;
    context.status =
      count === 0
        ? `Nothing to list for ${context.drafted.range.label}.`
        : `Drafted ${count} entr${count === 1 ? "y" : "ies"} for ${context.drafted.range.label} from the commit messages. Nothing is written until you choose Write.`;
    if (config.polish && count > 0) await this.polish(occurrenceId, scope, context, remainingMs);
  }

  /** Asks the writer role for better wording; any failure leaves the offline draft as it is. */
  private async polish(
    occurrenceId: string,
    scope: PluginHostScope,
    context: Context,
    remainingMs: number,
  ) {
    const { drafted, config } = context;
    if (!drafted) return;
    if (remainingMs < MIN_REQUEST_MS) {
      context.status += " No time was left to polish the wording.";
      return;
    }
    const { sent, left } = selection(drafted.entries);
    try {
      const done = (await this.effect(
        occurrenceId,
        {
          kind: "child.delegate",
          parentRunId: scope.runId,
          roleId: config.role,
          task: polishTask(sent, drafted.range.label, config),
        },
        Math.min(115_000, remainingMs),
      )) as { text?: unknown } | null;
      if (typeof done?.text !== "string") throw new Error("the writer returned no text");
      const parsed = parsePolish(done.text, sent, config);
      context.polish = parsed.polish;
      context.status = [
        `Polished ${parsed.polish.texts.size} of ${drafted.entries.length} entries.`,
        ...(parsed.rejected > 0
          ? [
              `${parsed.rejected} unusable rewrite${parsed.rejected === 1 ? " was" : "s were"} ignored.`,
            ]
          : []),
        ...(left > 0 ? [`${left} entries were too many to send and keep the commit wording.`] : []),
        "Nothing is written until you choose Write.",
      ].join(" ");
    } catch (error) {
      context.status =
        `${context.status} The writer's answer could not be used (${message(error)}); this is the offline draft.`.trim();
    }
  }

  /** A press, the range box, or Write; only Write changes a file, and only once the host asks the person. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const context = this.contexts.get(this.key(params.scope));
    if (!context || params.scope.profileId !== this.instance.profileId)
      throw new Error("Run /release-notes first");
    const { nodeId, value, occurrenceId, scope } = params;
    try {
      if (nodeId === "range" && value.kind === "input") {
        context.argument = value.text.trim().slice(0, RANGE_BYTES);
        await this.generate(occurrenceId, scope, context, 110_000);
      } else if (value.kind !== "press") throw new Error("Unsupported release-notes action");
      else if (nodeId === "polish") {
        context.status = "";
        await this.polish(occurrenceId, scope, context, 110_000);
      } else if (nodeId === "offline") {
        context.polish = undefined;
        context.status = "Showing the offline draft.";
      } else if (nodeId === "write") await this.write(occurrenceId, context);
      else throw new Error("Unsupported release-notes action");
    } catch (error) {
      context.status = message(error);
    }
    await this.publish(occurrenceId, scope, context);
    return { status: context.status };
  }

  private async write(occurrenceId: string, context: Context) {
    const shown = context.previewed;
    const { write } = this.compose(context);
    if (context.previewed !== shown) {
      context.status = `${context.config.changelogPath} changed after the preview; check the new preview and write again. Nothing was written.`;
      return;
    }
    if (!write) throw new Error("There is nothing to write.");
    // The host shows the change and asks the person first; a refusal throws and nothing is written.
    await this.effect(occurrenceId, write, 120_000);
    context.status = `Wrote the notes to ${context.config.changelogPath}.`;
  }
}

function versionFact(drafted: Drafted): string {
  const { range, bump, title } = drafted;
  if (bump === "none") return `no release needed (${BUMP_WHY.none}).`;
  const next = title.suggested
    ? ` -> ${title.suggested}${range.base ? ` (from ${range.base.text})` : ""}`
    : " (no earlier release tag to count from)";
  return `${bump} bump suggested, for ${BUMP_WHY[bump]}${next}`;
}
