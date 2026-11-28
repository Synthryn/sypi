import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, type Configuration, type Tone } from "./config.ts";
import {
  ALL,
  FILTER_BYTES,
  interactionsOf,
  panelChildren,
  select,
  type Node,
  type Query,
} from "./panel.ts";
import { age, Scanner, type Item, type Scan } from "./scan.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export const VIEWS = { panel: "todo-scan", status: "todo-scan-status" } as const;
export const IDLE = "Use /todos-code to see the TODO and FIXME markers in this workspace's code.";
const OFF = "The todo scan is turned off in its settings.";

/** What one session's panel shows. */
interface View {
  tag: string;
  filter: string;
  offset: number;
  /** The markers the panel last drew, to redraw it when the code changed. */
  drawn: string;
}

const COLUMNS = ["tag", "where", "text", "age", "author"];

export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private readonly views = new Map<string, View>();
  private readonly revisions = new Map<string, string>();
  private readonly statuses = new Map<string, string>();
  private readonly scanner: Scanner;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly registrations: { panel: Registration; status: Registration },
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {
    this.scanner = new Scanner(workspace, clock);
  }

  async settings(occurrenceId: string, scope: { readonly configRevision: string }) {
    const known = this.configs.get(scope.configRevision);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const config = configuration(captured.configuration);
    if (this.configs.size > 16) this.configs.clear();
    this.configs.set(scope.configRevision, config);
    return config;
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

  private viewOf(sessionId: string): View {
    let view = this.views.get(sessionId);
    if (!view) {
      view = { tag: ALL, filter: "", offset: 0, drawn: "" };
      this.views.set(sessionId, view);
    }
    return view;
  }

  /** Publications are serial: each needs the revision the last one returned. */
  private publish(
    occurrenceId: string,
    scope: PluginHostScope,
    registration: Registration,
    viewId: string,
    shown: { requiredInteractions: string[]; fallback: string; root: unknown },
  ) {
    const previous = this.queue;
    const run = (async () => {
      await previous;
      const key = JSON.stringify([
        registration.registrationId,
        scope.sessionId,
        scope.operationId,
        scope.runId,
      ]);
      const delivery = {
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
            viewId,
            viewRevision: randomUUID(),
          },
          requiredInteractions: shown.requiredInteractions,
          fallback: { kind: "text", text: shown.fallback.slice(0, 1024) },
          root: shown.root,
        },
      } as unknown as ContributionDelivery;
      const result = await this.effect(occurrenceId, {
        kind: "presentation.publish",
        registrationId: registration.registrationId,
        expectedRevision: this.revisions.get(key) ?? registration.revision,
        delivery,
      });
      const revision = (result as { revision?: unknown } | null)?.revision;
      if (typeof revision !== "string") throw new Error("Invalid presentation response");
      this.revisions.set(key, revision);
    })();
    this.queue = run.catch(() => undefined);
    return run;
  }

  private queryOf(view: View): Query {
    return { tag: view.tag, text: view.filter };
  }

  private async panel(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
    force: boolean,
  ) {
    const view = this.viewOf(scope.sessionId);
    const scan = this.scanner.scan(config, force);
    // Oldest-first needs every marker's age.
    if (config.sort === "age") this.scanner.blame(scan.items, config);
    const shown = select(scan.items, this.queryOf(view), config);
    const page = Math.max(0, Math.floor(Math.max(0, shown.length - 1) / config.itemsShown));
    view.offset = Math.max(0, Math.min(view.offset, page * config.itemsShown));
    this.scanner.blame(shown.slice(view.offset, view.offset + config.itemsShown), config);
    const children: Node[] = panelChildren({
      config,
      all: scan.items,
      shown,
      files: scan.files,
      capped: scan.capped,
      tag: view.tag,
      filter: view.filter,
      offset: view.offset,
      notice,
      now: this.clock(),
    });
    view.drawn = signature(scan);
    await this.publish(occurrenceId, scope, this.registrations.panel, VIEWS.panel, {
      requiredInteractions: interactionsOf(children),
      fallback: notice === "" ? IDLE : notice,
      root: { kind: "group", nodeId: "todo-scan", label: "Code markers", children },
    });
  }

  /** The status segment's text and tone for a scan; empty text hides it. */
  private statusOf(scan: Scan, config: Configuration): { text: string; tone: Tone } {
    if (config.status === "off") return { text: "", tone: "neutral" };
    const items = scan.items.filter(
      (item) => config.statusTags.length === 0 || config.statusTags.includes(item.tag),
    );
    if (items.length === 0) return { text: "", tone: "neutral" };
    const tone: Tone =
      config.statusDangerAt > 0 && items.length >= config.statusDangerAt
        ? "danger"
        : config.statusWarnAt > 0 && items.length >= config.statusWarnAt
          ? "warning"
          : "neutral";
    if (config.status === "count") return { text: `${config.statusLabel} ${items.length}`, tone };
    const counts = new Map<string, number>();
    for (const item of items) counts.set(item.tag, (counts.get(item.tag) ?? 0) + 1);
    return { text: [...counts].map(([tag, n]) => `${tag} ${n}`).join(" · "), tone };
  }

  private async status(
    occurrenceId: string,
    scope: PluginHostScope,
    scan: Scan,
    config: Configuration,
  ) {
    const { text, tone } = this.statusOf(scan, config);
    const shown = text === "" ? "" : `${tone}|${text}`;
    if ((this.statuses.get(scope.sessionId) ?? "") === shown) return;
    await this.publish(occurrenceId, scope, this.registrations.status, VIEWS.status, {
      fallback: text || "Todos",
      ...(text === "" || tone === "neutral"
        ? { requiredInteractions: ["text"], root: { kind: "text", nodeId: "todos", text } }
        : {
            requiredInteractions: ["badges"],
            root: { kind: "badges", nodeId: "todos", items: [{ label: text, tone }] },
          }),
    });
    this.statuses.set(scope.sessionId, shown);
  }

  /** `run.settled`: the agent may have changed the code, so the status segment and an open panel catch up. */
  async observe(params: PluginHostMethodMap["plugin.observe"]["params"]) {
    const { event } = params;
    if (event.phase !== "run.settled" || event.context.kind !== "operation") return;
    await this.refresh(params.occurrenceId, event.context.scope);
  }

  /** `message.before_request`: code edited between turns shows in the status and an open panel as the message goes out. */
  async hook(occurrenceId: string, input: PluginTransformInput) {
    try {
      await this.refresh(occurrenceId, input.scope);
    } catch (error) {
      process.stderr.write(`todo-scan: ${String(error).slice(0, 300)}\n`);
    }
    return { status: "unchanged" } as const;
  }

  private async refresh(occurrenceId: string, scope: PluginHostScope) {
    const config = await this.settings(occurrenceId, scope);
    const scan = config.enabled
      ? this.scanner.scan(config)
      : { items: [], files: 0, capped: false, at: 0 };
    await this.status(occurrenceId, scope, scan, config);
    const view = this.views.get(scope.sessionId);
    if (config.enabled && view && view.drawn !== signature(scan))
      await this.panel(occurrenceId, scope, config, "", false);
  }

  /** `/todos-code [filter]`: shows the panel; the text filters the markers. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > FILTER_BYTES)
    )
      throw new Error("Use /todos-code [filter]");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    const view = this.viewOf(scope.sessionId);
    if (typeof argument === "string") {
      view.filter = argument.trim();
      view.offset = 0;
    }
    await this.panel(occurrenceId, scope, config, "", true);
    await this.status(occurrenceId, scope, this.scanner.scan(config), config);
    return { status: "shown" };
  }

  /** A choice, a typed filter or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const view = this.viewOf(scope.sessionId);
    let notice = "";
    let force = false;
    if (!config.enabled) notice = OFF;
    else if (value.kind === "choice" && nodeId === "tag") {
      view.tag = value.optionId;
      view.offset = 0;
    } else if (value.kind === "input" && nodeId === "filter") {
      view.filter = value.text.trim().slice(0, FILTER_BYTES);
      view.offset = 0;
    } else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId === "refresh") force = true;
    else if (nodeId === "next") view.offset += config.itemsShown;
    else if (nodeId === "prev") view.offset -= config.itemsShown;
    else if (nodeId.startsWith("open:")) notice = await this.open(occurrenceId, config, nodeId);
    else if (nodeId.startsWith("client:"))
      notice =
        "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
    else notice = "That action is no longer available.";
    await this.panel(occurrenceId, scope, config, notice, force);
    await this.status(occurrenceId, scope, this.scanner.scan(config), config);
    return { status: notice.slice(0, 256) };
  }

  private async open(occurrenceId: string, config: Configuration, nodeId: string) {
    const at = nodeId.lastIndexOf(":");
    const path = nodeId.slice("open:".length, at);
    const line = Number(nodeId.slice(at + 1));
    const known = this.scanner
      .scan(config)
      .items.some((item) => item.path === path && item.line === line);
    if (!known) return "That marker moved: press Rescan.";
    const result = await this.effect(occurrenceId, { kind: "workspace.open", path, line });
    const status = (result as { status?: unknown } | null)?.status;
    return status === "requested"
      ? `Opened ${path}:${line} in the editor.`
      : `No editor is available in your client: ${path}:${line}`;
  }

  /** The `todos.scan` tool: a table of markers. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (tool !== "todos.scan") throw new Error("Unknown tool");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("Invalid input");
    const args = input as { [key: string]: PluginHostJson };
    for (const key of Object.keys(args))
      if (!["tag", "path", "filter", "limit"].includes(key)) throw new Error("Invalid input");
    const text = (key: string) => {
      const given = args[key];
      if (given === undefined) return "";
      if (typeof given !== "string") throw new Error(`${key} must be text`);
      return given;
    };
    const limit = args["limit"];
    if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
      throw new Error("limit must be a whole number from 1 to 100");
    const rows = Math.min(limit ?? config.toolRows, config.toolRows);
    const tag = text("tag");
    const scan = this.scanner.scan(config);
    if (config.sort === "age") this.scanner.blame(scan.items, config);
    const shown = select(
      scan.items,
      {
        tag: tag === "" ? ALL : config.caseSensitive ? tag : tag.toUpperCase(),
        text: text("filter"),
        path: text("path"),
      },
      config,
    );
    const page = shown.slice(0, rows);
    this.scanner.blame(page, config);
    const now = this.clock();
    return {
      type: "todos",
      summary:
        shown.length === 0
          ? `No markers found in ${scan.files} file${scan.files === 1 ? "" : "s"} of ${basename(this.workspace)}.`
          : `${shown.length} marker${shown.length === 1 ? "" : "s"}${shown.length > page.length ? `, first ${page.length} shown` : ""}${scan.capped ? " (the scan hit its limits)" : ""}.`,
      count: shown.length,
      columns: COLUMNS,
      rows: page.map((item) => [
        item.tag,
        `${item.path}:${item.line}`,
        item.text,
        item.changedAt === undefined
          ? ""
          : item.uncommitted
            ? "uncommitted"
            : age(item.changedAt, now),
        item.uncommitted ? "" : (item.author ?? ""),
      ]),
      truncated: shown.length > page.length,
    };
  }
}

const signature = (scan: Scan) =>
  JSON.stringify(scan.items.map((item: Item) => [item.path, item.line, item.tag, item.text]));
