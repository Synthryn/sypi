import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { ContributionDelivery, ContributionDescriptor } from "sypi/sdk/contributions";
import { render, type Format } from "./render.ts";
import { readSession, type Item } from "./session.ts";
import { confine, parseRequest } from "./target.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export const commandHandler = { id: "export", inputContract: "json-v1", outputContract: "json-v1" };
export const actionHandler = {
  id: "export-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const handlers = [commandHandler, actionHandler];

const IDLE = "Use /export [path] [--format html|md] to preview a session export.";
const root = {
  kind: "group" as const,
  nodeId: "export",
  label: "Export session",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "export",
    name: "export",
    description: "Export this session to an HTML or Markdown file",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "export-view",
    viewId: "export",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];

interface Pending {
  readonly path: string;
  readonly format: Format;
  readonly content: string;
}
interface Context {
  viewRevision: string;
  status: string;
  preview: string;
  pending?: Pending | undefined;
}

const PREVIEW_ENTRIES = 24;
const PREVIEW_LINE = 160;
const oneLine = (value: string, limit = PREVIEW_LINE): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};

/** A plain outline of what will be written: one line per entry, the first few only. */
export function outline(items: readonly Item[]): string {
  const lines = items.slice(0, PREVIEW_ENTRIES).map((item) => {
    if (item.kind === "message")
      return `${item.role === "user" ? "You" : "Assistant"}: ${oneLine(item.text)}`;
    const changed =
      item.diff === ""
        ? ""
        : ` (${item.diff.split("\n").filter((row) => /^[+-]/u.test(row)).length} changed lines)`;
    return `Tool ${item.name}${item.target === "" ? "" : ` ${item.target}`}: ${item.status}${changed}`;
  });
  const more = items.length - lines.length;
  return [...lines, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
}

export class ExportConsumer {
  private readonly contexts = new Map<string, Context>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly environment: { workspace: string; journal: string },
  ) {}
  private key(scope: PluginHostScope) {
    return JSON.stringify([scope.operationId, scope.runId]);
  }
  private async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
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
    const children = [
      { kind: "text" as const, nodeId: "status", text: context.status },
      ...(context.preview === ""
        ? []
        : [{ kind: "text" as const, nodeId: "preview", text: context.preview }]),
      ...(context.pending
        ? [
            { kind: "button" as const, nodeId: "write", label: "Write file" },
            { kind: "button" as const, nodeId: "cancel", label: "Discard" },
          ]
        : []),
    ];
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
          viewId: "export",
          viewRevision: randomUUID(),
        },
        requiredInteractions: context.pending ? ["group", "text", "button"] : ["group", "text"],
        fallback: { kind: "text", text: `${context.status}\n${context.preview}`.trim() },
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
  /** Reads, redacts and renders the session, then shows the preview; nothing is written yet. */
  async command(occurrenceId: string, scope: PluginHostScope, text: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (text !== undefined && text !== null && (typeof text !== "string" || text.length > 1024))
      throw new Error("Use /export [path] [--format html|md]");
    const key = this.key(scope);
    const context: Context = {
      viewRevision: this.contexts.get(key)?.viewRevision ?? this.view.revision,
      status: "",
      preview: "",
    };
    this.contexts.set(key, context);
    try {
      const now = new Date();
      const request = parseRequest(
        typeof text === "string" ? text : "",
        this.environment.workspace,
        now,
        scope.sessionId,
      );
      const items = readSession(this.environment.journal, scope);
      if (items.length === 0) throw new Error("This session has no messages to export yet");
      const { content, redactions } = render(request.format, items, {
        title: `SyPi session · ${basename(this.environment.workspace)}`,
        exportedAt: now,
        sessionId: scope.sessionId,
      });
      const shown = relative(this.environment.workspace, request.path);
      context.pending = { ...request, content };
      context.status = `Ready to write ${shown} (${request.format.toUpperCase()}, ${Buffer.byteLength(content).toLocaleString("en-US")} bytes, ${items.length} entries, ${redactions} secret-bearing strings masked). Nothing is written until you choose Write file.`;
      context.preview = outline(items);
    } catch (error) {
      context.status = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, context);
    return { status: context.status, pending: context.pending !== undefined };
  }
  /** The approval: only Write file touches the disk, and only at the previewed, still-free path. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const context = this.contexts.get(this.key(params.scope));
    if (!context || params.scope.profileId !== this.instance.profileId)
      throw new Error("Open /export first");
    const pending = context.pending;
    if (params.value.kind === "press" && pending && params.nodeId === "write") {
      try {
        const path = confine(pending.path, this.environment.workspace);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, pending.content, { flag: "wx", mode: 0o600 });
        context.status = `Wrote ${relative(this.environment.workspace, join(path))}`;
        context.preview = "";
        context.pending = undefined;
      } catch (error) {
        context.status = `Not written: ${error instanceof Error ? error.message : String(error)}`;
      }
    } else if (params.value.kind === "press" && pending && params.nodeId === "cancel") {
      context.status = "Export discarded; nothing was written.";
      context.preview = "";
      context.pending = undefined;
    } else throw new Error("Unsupported export action");
    await this.publish(params.occurrenceId, params.scope, context);
    return { status: context.status, pending: context.pending !== undefined };
  }
}
