import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import { digest, excerpt, readPlain, suggestionWrite } from "./apply.ts";
import { batches, collect, type ChangedFile } from "./collect.ts";
import { configuration, type Configuration } from "./config.ts";
import { root } from "./declarations.ts";
import { arrange, parseFindings, prompt, type Finding } from "./findings.ts";
import { interactionsOf, panelChildren, type Entry } from "./panel.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

interface Context {
  viewRevision: string;
  status: string;
  source: string;
  entries: Entry[];
  unreviewed: string[];
  config: Configuration;
  /** `--ci`: no panel, no questions; the result is a findings list and a verdict. */
  headless: boolean;
  /** Digest of each file's text as the review read it; Apply is refused when the file differs. */
  revisions: Map<string, string>;
}

const MIN_REQUEST_MS = 20_000;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class ReviewConsumer {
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

  private async publish(occurrenceId: string, scope: PluginHostScope, context: Context) {
    const children = panelChildren(context);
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
          viewId: "review",
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: context.status.slice(0, 1000) },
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

  /** `/review [--ci] [base|staged|commit <rev>|<ref1> <ref2> [request]|custom <request>|path|request]`: collects the diff, asks the reviewer role, shows the findings. */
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
      source: "Review",
      entries: [],
      unreviewed: [],
      config,
      headless: false,
      revisions: new Map(),
    };
    const ci = /^--ci(?:\s+|$)/u.exec(argument);
    context.headless = ci !== null;
    let failed = false;
    this.contexts.set(key, context);
    try {
      await this.review(
        occurrenceId,
        scope,
        context,
        ci ? argument.slice(ci[0].length) : argument,
        remainingMs,
      );
    } catch (error) {
      context.status = message(error);
      failed = true;
    }
    if (!context.headless) {
      await this.publish(occurrenceId, scope, context);
      return { status: context.status, findings: context.entries.length };
    }
    // A review that could not run, or left files unread, is not a pass.
    const findings = context.entries.map((entry) => entry.finding);
    const blocking = findings.some((f) => f.severity === "critical" || f.severity === "high");
    return {
      status: context.status,
      verdict: failed || blocking || context.unreviewed.length > 0 ? "fail" : "pass",
      findings,
      unreviewed: context.unreviewed,
    };
  }

  private async review(
    occurrenceId: string,
    scope: PluginHostScope,
    context: Context,
    argument: string,
    remainingMs: number,
  ) {
    const started = Date.now();
    const { config } = context;
    const collected = await collect(this.workspace, argument, config);
    context.source = collected.source;
    context.unreviewed = collected.skipped.map((item) => `${item.path} (${item.why})`);
    if (collected.files.length === 0) {
      context.status = `Nothing to review in ${collected.source}.`;
      return;
    }
    const packed = batches(collected.files, config.maxDiffBytes, config.maxRequests);
    const reviewed = new Set(collected.files.map((file) => file.path));
    const found: Omit<Finding, "id">[] = [];
    const notes: string[] = [];
    let rejected = 0;
    const left: ChangedFile[] = [...packed.left];
    for (const batch of packed.batches) {
      const room = remainingMs - (Date.now() - started);
      if (room < MIN_REQUEST_MS) {
        left.push(...batch);
        continue;
      }
      try {
        const done = (await this.effect(
          occurrenceId,
          {
            kind: "child.delegate",
            parentRunId: scope.runId,
            roleId: config.role,
            task: prompt(batch, collected.source, config, {
              request: collected.request,
              headless: context.headless,
            }),
          },
          Math.min(115_000, room),
        )) as { text?: unknown } | null;
        if (typeof done?.text !== "string") throw new Error("the reviewer returned no text");
        const parsed = parseFindings(done.text, reviewed, config);
        found.push(...parsed.findings);
        rejected += parsed.rejected;
      } catch (error) {
        left.push(...batch);
        notes.push(`The reviewer's answer could not be used (${message(error)}).`);
      }
    }
    context.unreviewed.push(...left.map((file) => file.path));
    context.entries = arrange(found, config.maxFindings).map((finding) => ({
      finding: this.checked(context, finding),
      state: "open",
    }));
    const count = collected.files.length - left.length;
    context.status = [
      `Reviewed ${count} file${count === 1 ? "" : "s"} (${collected.source}).`,
      ...(rejected > 0
        ? [`${rejected} malformed finding${rejected === 1 ? " was" : "s were"} discarded.`]
        : []),
      ...notes,
      ...(context.headless ? [] : ["Nothing is changed until you choose Apply suggestion."]),
    ].join(" ");
  }

  /** Remembers the file as reviewed; a suggestion that does not match it exactly once is dropped. */
  private checked(context: Context, finding: Finding): Finding {
    const plain = { ...finding, suggestion: undefined };
    let text: string;
    try {
      text = readPlain(this.workspace, finding.file).text;
    } catch {
      return plain;
    }
    if (!context.revisions.has(finding.file)) context.revisions.set(finding.file, digest(text));
    const old = finding.suggestion?.old;
    return old !== undefined &&
      text.indexOf(old) >= 0 &&
      text.indexOf(old) === text.lastIndexOf(old)
      ? finding
      : plain;
  }

  /** Only Apply writes, and only while the file still is what the review read. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const context = this.contexts.get(this.key(params.scope));
    if (!context || params.scope.profileId !== this.instance.profileId)
      throw new Error("Run /review first");
    const { nodeId, value } = params;
    const [verb, id] = nodeId.split(":");
    const entry = context.entries.find((item) => item.finding.id === id);
    try {
      if (value.kind !== "press" || !entry) throw new Error("Unsupported review action");
      const { finding } = entry;
      if (verb === "open") {
        entry.context =
          entry.context === undefined
            ? excerpt(
                readPlain(this.workspace, finding.file).text,
                finding.line,
                context.config.contextLines,
              )
            : undefined;
        context.status = `${finding.file}:${finding.line}`;
        // Also show it in the client's editor pane; a client without one just keeps the excerpt.
        if (context.config.openInEditor)
          await this.effect(params.occurrenceId, {
            kind: "workspace.open",
            path: finding.file,
            line: finding.line,
          }).catch(() => undefined);
      } else if (verb === "dismiss") {
        entry.state = "dismissed";
        context.status = `Dismissed: ${finding.title}`;
      } else if (verb === "apply" && entry.state === "open") {
        const reviewed = context.revisions.get(finding.file);
        if (reviewed === undefined) throw new Error(`${finding.file} was not available to review`);
        const { effect, next } = suggestionWrite(this.workspace, finding, reviewed);
        // The host asks the person first; a refusal throws and nothing is written.
        await this.effect(params.occurrenceId, effect, 120_000);
        context.revisions.set(finding.file, digest(next));
        entry.state = "applied";
        for (const other of context.entries)
          if (other.finding.file === finding.file) other.context = undefined;
        context.status = `Applied the suggestion to ${finding.file}.`;
      } else throw new Error("Unsupported review action");
    } catch (error) {
      context.status = message(error);
    }
    await this.publish(params.occurrenceId, params.scope, context);
    return { status: context.status };
  }
}
