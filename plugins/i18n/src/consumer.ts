import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { Report } from "./compare.ts";
import { configuration, VIEWS, type Configuration, type SyncMode, type View } from "./config.ts";
import {
  FILTER_BYTES,
  interactionsOf,
  panelChildren,
  toneOf,
  type Node,
  type Tone,
} from "./panel.ts";
import { Host, type Registration, type Request } from "./host.ts";
import { Scanner, type Scan } from "./scanner.ts";
import { plan, selection, writeChanges, type Plan } from "./sync.ts";
import { check, checkInput, resolveLocale, syncInput, syncTable } from "./tools.ts";
import { translateMissing } from "./translate.ts";

export type { Registration, Request } from "./host.ts";
export const VIEW_IDS = { panel: "i18n", status: "i18n-status" } as const;
export const IDLE = "Use /i18n to see how complete each locale is and which keys are missing.";
const OFF = "i18n is turned off in its settings.";
const WRITE_MS = 120_000;
const HANDOFF_MS = 20_000;
const USAGE = "Use /i18n [filter] or /i18n sync <locale> [copy|empty|translate]";

/** What one session's panel shows. */
interface PanelView {
  locale: string;
  view: View;
  filter: string;
  offset: number;
  /** What the panel last drew, to redraw it when the files changed. */
  drawn: string;
}

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 200);

const signature = (report: Report) =>
  JSON.stringify([
    report.locales.map((item) => [
      item.code,
      item.done,
      item.missing.length,
      item.extra.length,
      item.placeholders.length,
    ]),
    report.unused.length,
    report.undefinedKeys.length,
  ]);

export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private readonly views = new Map<string, PanelView>();
  private readonly statuses = new Map<string, string>();
  private readonly scanner: Scanner;
  private readonly host: Host;

  constructor(
    readonly instance: PluginHostInstance,
    request: Request,
    private readonly registrations: { panel: Registration; status: Registration },
    private readonly workspace: string,
    clock: () => number = Date.now,
  ) {
    this.host = new Host(instance, request);
    this.scanner = new Scanner(workspace, clock);
  }

  async settings(occurrenceId: string, scope: { readonly configRevision: string }) {
    const known = this.configs.get(scope.configRevision);
    if (known) return known;
    const captured = await this.host.request("host.configuration.read", {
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

  private viewOf(sessionId: string): PanelView {
    let view = this.views.get(sessionId);
    if (!view) {
      view = { locale: "", view: "missing", filter: "", offset: 0, drawn: "" };
      this.views.set(sessionId, view);
    }
    return view;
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
    const children: Node[] = panelChildren({
      config,
      report: scan.report,
      locale: view.locale,
      view: view.view,
      filter: view.filter,
      offset: view.offset,
      capped: scan.capped,
      notice,
    });
    view.drawn = signature(scan.report);
    await this.host.publish(occurrenceId, scope, this.registrations.panel, VIEW_IDS.panel, {
      requiredInteractions: interactionsOf(children),
      fallback: notice === "" ? IDLE : notice,
      root: { kind: "group", nodeId: "i18n", label: "Translations", children },
    });
  }

  /** The status segment's text and tone; empty text hides it. */
  private statusOf(report: Report, config: Configuration): { text: string; tone: Tone } {
    if (config.status === "off" || report.locales.length === 0)
      return { text: "", tone: "neutral" };
    if (config.status === "missing") {
      const missing = report.locales.reduce((sum, item) => sum + item.total - item.done, 0);
      const worst = Math.min(...report.locales.map((item) => item.percent));
      return missing === 0
        ? { text: "", tone: "neutral" }
        : { text: `${config.statusLabel} ${missing} missing`, tone: toneOf(worst, config) };
    }
    const worst = Math.min(...report.locales.map((item) => item.percent));
    return { text: `${config.statusLabel} ${worst}%`, tone: toneOf(worst, config) };
  }

  private async status(
    occurrenceId: string,
    scope: PluginHostScope,
    scan: Scan,
    config: Configuration,
  ) {
    const { text, tone } = this.statusOf(scan.report, config);
    const shown = text === "" ? "" : `${tone}|${text}`;
    if ((this.statuses.get(scope.sessionId) ?? "") === shown) return;
    await this.host.publish(occurrenceId, scope, this.registrations.status, VIEW_IDS.status, {
      fallback: text || "i18n",
      ...(text === "" || tone === "neutral"
        ? { requiredInteractions: ["text"], root: { kind: "text", nodeId: "i18n", text } }
        : {
            requiredInteractions: ["badges"],
            root: { kind: "badges", nodeId: "i18n", items: [{ label: text, tone }] },
          }),
    });
    this.statuses.set(scope.sessionId, shown);
  }

  /** `run.settled`: the agent may have changed the files, so the status segment and an open panel catch up. */
  async observe(params: PluginHostMethodMap["plugin.observe"]["params"]) {
    const { event } = params;
    if (event.phase !== "run.settled" || event.context.kind !== "operation") return;
    const scope = event.context.scope;
    const config = await this.settings(params.occurrenceId, scope);
    // The run may have changed any file: a settled run is reason enough to read again.
    const scan = config.enabled ? this.scanner.scan(config, true) : undefined;
    if (!scan) return;
    await this.status(params.occurrenceId, scope, scan, config);
    const view = this.views.get(scope.sessionId);
    if (view && view.drawn !== signature(scan.report))
      await this.panel(params.occurrenceId, scope, config, "", false);
  }

  /** `/i18n [filter]` shows the panel; `/i18n sync <locale> [mode]` adds the missing keys. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > FILTER_BYTES)
    )
      throw new Error(USAGE);
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    const text = typeof argument === "string" ? argument.trim() : "";
    const view = this.viewOf(scope.sessionId);
    const [verb = "", given = "", mode = "", ...extra] = text.split(/\s+/u);
    let notice = "";
    if (verb.toLowerCase() === "sync") {
      if (given === "" || extra.length > 0) throw new Error(USAGE);
      notice = await this.syncCommand(occurrenceId, scope, config, given, mode);
      view.offset = 0;
    } else {
      view.filter = text;
      view.offset = 0;
    }
    await this.panel(occurrenceId, scope, config, notice, true);
    await this.status(occurrenceId, scope, this.scanner.scan(config), config);
    return { status: notice === "" ? "shown" : "synced" };
  }

  private async syncCommand(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    given: string,
    mode: string,
  ) {
    const scan = this.scanner.scan(config, true);
    const locale = resolveLocale(scan, given);
    if (!locale)
      return `Unknown locale ${given}. Locales: ${scan.report.locales.map((item) => item.code).join(", ") || "none found"}.`;
    const chosen = mode === "" ? config.syncMode : mode;
    if (chosen !== "copy" && chosen !== "empty" && chosen !== "translate") throw new Error(USAGE);
    if (chosen === "translate") {
      await this.host.effect(
        occurrenceId,
        {
          kind: "child.delegate",
          parentRunId: scope.runId,
          tool: "i18n.sync",
          input: { locale, mode: "translate" },
        },
        HANDOFF_MS,
      );
      return `Translation for ${locale} started: approve the tool and the write when asked; the result lands in the conversation.`;
    }
    const done = await this.sync(occurrenceId, scope, config, locale, chosen, {}, true);
    return done.summary;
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
    else if (value.kind === "choice" && nodeId === "locale") {
      view.locale = value.optionId;
      view.offset = 0;
    } else if (value.kind === "choice" && nodeId === "view") {
      if ((VIEWS as readonly string[]).includes(value.optionId)) view.view = value.optionId as View;
      view.offset = 0;
    } else if (value.kind === "input" && nodeId === "filter") {
      view.filter = value.text.trim().slice(0, FILTER_BYTES);
      view.offset = 0;
    } else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId === "refresh") force = true;
    else if (nodeId === "next") view.offset += config.rowsShown;
    else if (nodeId === "prev") view.offset = Math.max(0, view.offset - config.rowsShown);
    else if (nodeId === "sync") notice = await this.syncPanel(occurrenceId, scope, config, view);
    else if (nodeId.startsWith("open:"))
      notice = await this.open(occurrenceId, config, nodeId.slice("open:".length));
    else if (nodeId.startsWith("client:"))
      notice =
        "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
    else notice = "That action is no longer available.";
    await this.panel(occurrenceId, scope, config, notice, force);
    await this.status(occurrenceId, scope, this.scanner.scan(config), config);
    return { status: notice.slice(0, 256) };
  }

  private async syncPanel(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    view: PanelView,
  ) {
    const scan = this.scanner.scan(config, true);
    const locale = scan.report.locales.some((item) => item.code === view.locale)
      ? view.locale
      : scan.report.locales[0]?.code;
    if (!locale) return "No locale to add keys to.";
    // A panel action cannot start a child: translating is the /i18n sync <locale> translate command.
    const mode: SyncMode = config.syncMode === "empty" ? "empty" : "copy";
    try {
      return (await this.sync(occurrenceId, scope, config, locale, mode, {}, true)).summary;
    } catch (error) {
      return `Not written: ${message(error)}`;
    }
  }

  private async open(occurrenceId: string, config: Configuration, path: string) {
    const known = this.scanner
      .scan(config)
      .report.locales.some((item) => item.files.includes(path));
    if (!known) return "That file moved: press Rescan.";
    const result = await this.host.effect(occurrenceId, { kind: "workspace.open", path });
    return (result as { status?: unknown } | null)?.status === "requested"
      ? `Opened ${path} in the editor.`
      : `No editor is available in your client: ${path}`;
  }

  /** Plans (translating when asked) and, with `apply`, writes the files one approved diff at a time. */
  private async sync(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    locale: string,
    mode: SyncMode,
    options: { keys?: readonly string[] | undefined; limit?: number | undefined },
    apply: boolean,
  ): Promise<{ plan: Plan; written: number; summary: string; notes: string[] }> {
    const scan = this.scanner.scan(config, true);
    const chosen = selection(scan, config, locale, options);
    if (!chosen) throw new Error(`Unknown locale ${locale}.`);
    const notes: string[] = [];
    const effect = (spec: PluginHostEffectSpec) => this.host.effect(occurrenceId, spec, WRITE_MS);
    let values: Map<string, string> | undefined;
    if (mode === "translate" && chosen.missing.length > 0) {
      const done = await translateMissing(
        effect,
        scope.runId,
        scan,
        chosen.missing,
        locale,
        config,
      );
      values = done.values;
      notes.push(...done.notes);
    }
    const planned = plan(
      this.workspace,
      scan,
      config,
      locale,
      mode,
      chosen.missing,
      chosen.remaining,
      values,
    );
    let written = 0;
    if (apply) {
      const done = await writeChanges(effect, planned);
      written = done.written;
      notes.push(...done.notes);
    }
    if (written > 0) this.scanner.scan(config, true);
    const table = syncTable(planned, written, config.toolRows, notes);
    return { plan: planned, written, summary: table.summary, notes };
  }

  /** The tools: `i18n.check` (a read-only table) and `i18n.sync` (proposes, then writes through the host). */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (tool !== "i18n.check" && tool !== "i18n.sync") throw new Error("Unknown tool");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    if (tool === "i18n.check")
      return check(
        this.scanner.scan(config),
        config,
        checkInput(input, config),
      ) as unknown as PluginHostJson;
    const given = syncInput(input);
    const scan = this.scanner.scan(config, true);
    const locale = resolveLocale(scan, given.locale);
    if (!locale)
      throw new Error(
        `Unknown locale ${given.locale}. Locales: ${scan.report.locales.map((item) => item.code).join(", ") || "none found"}.`,
      );
    const done = await this.sync(
      occurrenceId,
      scope,
      config,
      locale,
      given.mode ?? config.syncMode,
      given,
      given.apply,
    );
    return syncTable(
      done.plan,
      done.written,
      config.toolRows,
      done.notes,
    ) as unknown as PluginHostJson;
  }
}
