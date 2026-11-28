import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, VIEWS, type Configuration, type View } from "./config.ts";
import { Host, type Registration, type Request } from "./host.ts";
import { FILTER_BYTES, interactionsOf, panelChildren } from "./panel.ts";
import { Scanner } from "./scanner.ts";
import { plan, syncable, writeChanges } from "./sync.ts";
import { check, checkInput } from "./tools.ts";

export type { Registration, Request } from "./host.ts";
export const VIEW_ID = "env-files";
export const IDLE = "Use /env to check your .env files against their templates.";
const OFF = "env-files is turned off in its settings.";
const WRITE_MS = 120_000;
const USAGE = "Use /env [filter] or /env sync [file]";

/** What one session's panel shows. */
interface PanelView {
  view: View | undefined;
  filter: string;
}

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 200);

export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private readonly views = new Map<string, PanelView>();
  private readonly scanner: Scanner;
  private readonly host: Host;

  constructor(
    readonly instance: PluginHostInstance,
    request: Request,
    private readonly registration: Registration,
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
      view = { view: undefined, filter: "" };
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
    const state = this.viewOf(scope.sessionId);
    const children = panelChildren({
      config,
      scan: this.scanner.scan(config, force),
      view: state.view ?? config.view,
      filter: state.filter,
      notice,
    });
    await this.host.publish(occurrenceId, scope, this.registration, VIEW_ID, {
      requiredInteractions: interactionsOf(children),
      fallback: notice === "" ? IDLE : notice,
      root: { kind: "group", nodeId: "env-files", label: ".env files", children },
    });
  }

  /** `/env [filter]` shows the panel; `/env sync [file]` adds the keys the templates have and files lack. */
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
    const [verb = "", ...rest] = text.split(/\s+/u);
    let notice = "";
    if (verb.toLowerCase() === "sync") {
      if (rest.length > 1) throw new Error(USAGE);
      notice = await this.sync(occurrenceId, config, rest[0]);
    } else this.viewOf(scope.sessionId).filter = text;
    await this.panel(occurrenceId, scope, config, notice, true);
    return { status: notice === "" ? "shown" : "synced" };
  }

  /** A choice, a typed filter or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const state = this.viewOf(scope.sessionId);
    let notice = "";
    let force = false;
    if (!config.enabled) notice = OFF;
    else if (value.kind === "choice" && nodeId === "view") {
      if ((VIEWS as readonly string[]).includes(value.optionId))
        state.view = value.optionId as View;
    } else if (value.kind === "input" && nodeId === "filter")
      state.filter = value.text.trim().slice(0, FILTER_BYTES);
    else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId === "refresh") force = true;
    else if (nodeId === "syncall") notice = await this.sync(occurrenceId, config, undefined);
    else if (nodeId.startsWith("sync:"))
      notice = await this.sync(occurrenceId, config, nodeId.slice("sync:".length));
    else if (nodeId.startsWith("open:"))
      notice = await this.open(occurrenceId, config, nodeId.slice("open:".length));
    else notice = "That action is no longer available.";
    await this.panel(occurrenceId, scope, config, notice, force || notice !== "");
    return { status: notice.slice(0, 256) };
  }

  private async open(occurrenceId: string, config: Configuration, path: string) {
    const known = this.scanner.scan(config).files.some((file) => file.exists && file.path === path);
    if (!known) return "That file moved: press Rescan.";
    const result = await this.host.effect(occurrenceId, { kind: "workspace.open", path });
    return (result as { status?: unknown } | null)?.status === "requested"
      ? `Opened ${path} in the editor.`
      : `No editor is available in your client: ${path}`;
  }

  /** Adds `KEY=` lines for the missing keys of one file, or of every file; the host asks to approve each diff. */
  private async sync(occurrenceId: string, config: Configuration, path: string | undefined) {
    const scan = this.scanner.scan(config, true);
    const wanted = scan.files.filter((file) => path === undefined || file.path === path);
    if (path !== undefined && wanted.length === 0)
      return `No env file ${path}. Files: ${scan.files.map((file) => file.path).join(", ") || "none found"}.`;
    const todo = wanted.filter((file) => syncable(file, config));
    if (todo.length === 0)
      return wanted.some((file) => !file.template && !file.exists && file.missing.length > 0)
        ? "That file does not exist and createMissingFile is off."
        : "Nothing to add: every file has the keys of its template.";
    const planned = plan(this.workspace, todo, config);
    const effect = (spec: PluginHostEffectSpec) => this.host.effect(occurrenceId, spec, WRITE_MS);
    const done = await writeChanges(effect, planned).catch((error: unknown) => ({
      written: 0,
      files: 0,
      notes: [`Not written: ${message(error)}`],
    }));
    this.scanner.scan(config, true);
    const parts = [
      done.written > 0
        ? `Added ${done.written} key${done.written === 1 ? "" : "s"} with empty values to ${done.files} file${done.files === 1 ? "" : "s"}.`
        : "Nothing was written.",
      ...planned.skipped.map((item) => `${item.path} skipped (${item.why}).`),
      ...done.notes,
    ];
    return parts.join(" ").slice(0, 500);
  }

  /** `env.check`: a read-only table of names, lines and counts. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (tool !== "env.check") throw new Error("Unknown tool");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    return check(this.scanner.scan(config), checkInput(input, config)) as unknown as PluginHostJson;
  }
}
