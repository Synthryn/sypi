import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import { analyze } from "./analyze.ts";
import { configuration, type Configuration } from "./config.ts";
import { INTERACTIONS, root } from "./declarations.ts";
import { unified } from "./diff.ts";
import { fromReply, merged, prompt, scanned } from "./draft.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "diff"; nodeId: string; label: string; text: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | { kind: "button"; nodeId: string; label: string };

interface Context {
  viewRevision: string;
  phase: "idle" | "preview" | "edit";
  status: string;
  path: string;
  fileName: string;
  /** The file as previewed; `undefined` when it did not exist. Saving is refused if it changed. */
  before: string | undefined;
  draft: string;
  maxBytes: number;
}

const MAX_EXISTING = 256 * 1024;
const MAX_DIFF = 20000;
const digest = (text: string | undefined) =>
  text === undefined ? "absent" : createHash("sha256").update(text).digest("hex");
const lines = (text: string) => text.replace(/\n$/u, "").split("\n").length;

/** The file as it is now: `undefined` when absent; a refusal for anything but a plain file. */
function current(path: string, name: string): string | undefined {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return undefined;
  }
  if (!stat.isFile())
    throw new Error(
      `${name} is not a regular file; choose another fileName in the package settings.`,
    );
  if (stat.size > MAX_EXISTING)
    throw new Error(
      `${name} is larger than ${MAX_EXISTING / 1024} KiB; /init will not rewrite it.`,
    );
  return readFileSync(path, "utf8");
}

export class InitConsumer {
  private readonly contexts = new Map<string, Context>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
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

  private nodes(context: Context): Node[] {
    const status: Node = { kind: "text", nodeId: "status", text: context.status };
    if (context.phase === "preview") {
      const diff = unified(context.before, context.draft);
      const summary =
        context.before === undefined
          ? `New file ${context.fileName}: ${lines(context.draft)} lines`
          : diff.added + diff.removed === 0
            ? `${context.fileName} already matches this draft`
            : `Changes to ${context.fileName}: +${diff.added} −${diff.removed}`;
      return [
        status,
        { kind: "text", nodeId: "summary", text: summary },
        {
          kind: "diff",
          nodeId: "diff",
          label: context.fileName,
          text:
            diff.text.length > MAX_DIFF
              ? `${diff.text.slice(0, MAX_DIFF)}\n… (diff cut)`
              : diff.text,
        },
        { kind: "button", nodeId: "save", label: "Save" },
        { kind: "button", nodeId: "edit", label: "Edit" },
        { kind: "button", nodeId: "cancel", label: "Cancel" },
      ];
    }
    if (context.phase === "edit")
      return [
        status,
        {
          kind: "input",
          nodeId: "draft",
          label: context.fileName,
          value: context.draft,
          maxBytes: context.maxBytes,
        },
        { kind: "button", nodeId: "review", label: "Review changes" },
        { kind: "button", nodeId: "cancel", label: "Cancel" },
      ];
    return [status];
  }

  private async publish(occurrenceId: string, scope: PluginHostScope, context: Context) {
    const children = this.nodes(context);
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
          viewId: "init",
          viewRevision: randomUUID(),
        },
        requiredInteractions: INTERACTIONS.filter(
          (kind) => kind === "group" || children.some((child) => child.kind === kind),
        ),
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

  /** Scans the workspace, drafts the file (the child role refines it), then shows the diff; nothing is written. */
  async command(occurrenceId: string, scope: PluginHostScope, remainingMs: number) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const path = join(this.workspace, config.fileName);
    const key = this.key(scope);
    const context: Context = {
      viewRevision: this.contexts.get(key)?.viewRevision ?? this.view.revision,
      phase: "idle",
      status: "",
      path,
      fileName: config.fileName,
      before: undefined,
      draft: "",
      maxBytes: config.maxBytes,
    };
    this.contexts.set(key, context);
    try {
      context.before = current(path, config.fileName);
      const facts = analyze(this.workspace, config);
      const base = scanned(facts, config);
      const fallback = context.before === undefined ? base : merged(context.before, facts, config);
      context.draft = fallback;
      context.status = config.useModel
        ? "Review the draft. Nothing is written until you choose Save."
        : "Drafted from a scan of the workspace (the model is off). Nothing is written until you choose Save.";
      if (config.useModel)
        await this.refine(occurrenceId, scope, context, config, base, remainingMs);
      if (Buffer.byteLength(context.draft) > config.maxBytes)
        throw new Error(
          `The draft is over the ${config.maxBytes}-byte limit; narrow the sections in the package settings.`,
        );
      if (!/^## /mu.test(context.draft))
        throw new Error(
          "Nothing to draft from: no build files, folders or conventions were found.",
        );
      context.phase = "preview";
    } catch (error) {
      context.phase = "idle";
      context.status = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, context);
    return { status: context.status, phase: context.phase };
  }

  private async refine(
    occurrenceId: string,
    scope: PluginHostScope,
    context: Context,
    config: Configuration,
    base: string,
    remainingMs: number,
  ) {
    try {
      const done = (await this.effect(
        occurrenceId,
        {
          kind: "child.delegate",
          parentRunId: scope.runId,
          roleId: config.role,
          task: prompt(base, context.before, config),
        },
        Math.min(115_000, remainingMs),
      )) as { text?: unknown } | null;
      if (typeof done?.text !== "string") throw new Error("the model returned no text");
      context.draft = fromReply(done.text, config);
    } catch (error) {
      context.status = `The model could not refine the draft (${error instanceof Error ? error.message : String(error)}); this is the scan-based draft. Nothing is written until you choose Save.`;
    }
  }

  /** Only Save touches the disk, and only while the file still is what the preview was built from. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const context = this.contexts.get(this.key(params.scope));
    if (!context || params.scope.profileId !== this.instance.profileId)
      throw new Error("Open /init first");
    const { nodeId, value } = params;
    try {
      if (value.kind === "input" && context.phase === "edit" && nodeId === "draft")
        context.draft = value.text.endsWith("\n") ? value.text : `${value.text}\n`;
      else if (value.kind === "press" && context.phase === "preview" && nodeId === "edit") {
        context.phase = "edit";
        context.status = "Edit the file, then choose Review changes.";
      } else if (value.kind === "press" && context.phase === "edit" && nodeId === "review") {
        context.phase = "preview";
        context.status = "Review the draft. Nothing is written until you choose Save.";
      } else if (value.kind === "press" && context.phase !== "idle" && nodeId === "cancel") {
        context.phase = "idle";
        context.status = "Cancelled; nothing was written.";
      } else if (value.kind === "press" && context.phase === "preview" && nodeId === "save")
        this.save(context);
      else throw new Error("Unsupported init action");
    } catch (error) {
      context.status = error instanceof Error ? error.message : String(error);
    }
    await this.publish(params.occurrenceId, params.scope, context);
    return { status: context.status, phase: context.phase };
  }

  private save(context: Context) {
    const now = current(context.path, context.fileName);
    if (digest(now) !== digest(context.before)) {
      context.phase = "idle";
      throw new Error(
        `${context.fileName} changed after the preview; run /init again. Nothing was written.`,
      );
    }
    if (context.before === undefined)
      writeFileSync(context.path, context.draft, { flag: "wx", mode: 0o644 });
    else {
      // Same folder, then rename: a failed write never leaves a half-written instructions file.
      const mode = lstatSync(context.path).mode & 0o777;
      const temporary = `${context.path}.${randomUUID().slice(0, 8)}.tmp`;
      try {
        writeFileSync(temporary, context.draft, { flag: "wx", mode });
        renameSync(temporary, context.path);
      } catch (error) {
        try {
          unlinkSync(temporary);
        } catch {
          // never created
        }
        throw error;
      }
    }
    context.phase = "idle";
    context.status = `Saved ${context.fileName} (${lines(context.draft)} lines).`;
  }
}
