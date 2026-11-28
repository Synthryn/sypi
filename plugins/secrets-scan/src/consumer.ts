import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { PluginControllerInput, PluginControllerOutput } from "sypi/sdk/hooks";
import { allowWrite } from "./allow.ts";
import { configuration, SOURCES, type Configuration, type Source } from "./config.ts";
import { Host, type Registration, type Request } from "./host.ts";
import { FILTER_BYTES, interactionsOf, panelChildren, REASON_BYTES } from "./panel.ts";
import { Scanner } from "./scanner.ts";
import { placeOf, scanInput, table } from "./tools.ts";

export type { Registration, Request } from "./host.ts";
export const VIEW_ID = "secrets";
export const IDLE = "Use /secrets to look for leaked credentials in this workspace.";
export const TOOL = "secrets.scan";
const OFF = "secrets-scan is turned off in its settings.";
const WRITE_MS = 120_000;
const USAGE = "Use /secrets [filter], /secrets history or /secrets tree";

/** What one session's panel shows. */
interface PanelView {
  source: Source | undefined;
  filter: string;
  reason: string;
  picked: string | undefined;
}

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 200);

export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private readonly views = new Map<string, PanelView>();
  /** Per session, the findings the settle guard already warned about. */
  private readonly warned = new Map<string, Set<string>>();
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
      view = { source: undefined, filter: "", reason: "", picked: undefined };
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
      scan: this.scanner.scan(config, state.source ?? config.source, force),
      filter: state.filter,
      reason: state.reason,
      picked: state.picked,
      notice,
    });
    await this.host.publish(occurrenceId, scope, this.registration, VIEW_ID, {
      requiredInteractions: interactionsOf(children),
      fallback: notice === "" ? IDLE : notice,
      root: { kind: "group", nodeId: "secrets", label: "Secrets", children },
    });
  }

  /** `/secrets [filter]` shows the panel; `/secrets history` and `/secrets tree` pick what is scanned. */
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
    const state = this.viewOf(scope.sessionId);
    if ((SOURCES as readonly string[]).includes(text)) state.source = text as Source;
    else state.filter = text;
    await this.panel(occurrenceId, scope, config, "", true);
    return { status: "shown" };
  }

  /** A choice, a typed text or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const state = this.viewOf(scope.sessionId);
    let notice = "";
    let force = false;
    if (!config.enabled) notice = OFF;
    else if (value.kind === "choice" && nodeId === "source") {
      if ((SOURCES as readonly string[]).includes(value.optionId))
        state.source = value.optionId as Source;
    } else if (value.kind === "choice" && nodeId === "pick") state.picked = value.optionId;
    else if (value.kind === "input" && nodeId === "filter")
      state.filter = value.text.trim().slice(0, FILTER_BYTES);
    else if (value.kind === "input" && nodeId === "reason")
      state.reason = value.text.slice(0, REASON_BYTES);
    else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId === "refresh") force = true;
    else if (nodeId === "open" || nodeId === "allow") {
      const scan = this.scanner.scan(config, state.source ?? config.source);
      const found = scan.findings.find((f) => f.id === state.picked) ?? scan.findings[0];
      notice =
        found === undefined
          ? "That finding moved: press Rescan."
          : nodeId === "open"
            ? await this.open(occurrenceId, found.path, found.line)
            : await this.allow(occurrenceId, config, state, found);
      force = nodeId === "allow";
    } else notice = "That action is no longer available.";
    await this.panel(occurrenceId, scope, config, notice, force || notice !== "");
    return { status: notice.slice(0, 256) };
  }

  private async open(occurrenceId: string, path: string, line: number) {
    const result = await this.host.effect(occurrenceId, { kind: "workspace.open", path, line });
    return (result as { status?: unknown } | null)?.status === "requested"
      ? `Opened ${path}:${line} in the editor.`
      : `No editor is available in your client: ${path}:${line}`;
  }

  /** Adds the finding's fingerprint to the allowlist; the host shows the diff and asks first. */
  private async allow(
    occurrenceId: string,
    config: Configuration,
    state: PanelView,
    found: { fingerprint: string; rule: string; path: string },
  ) {
    const reason = state.reason.trim() === "" ? config.defaultReason : state.reason.trim();
    try {
      await this.host.effect(
        occurrenceId,
        allowWrite(this.workspace, {
          fingerprint: found.fingerprint,
          rule: found.rule,
          path: found.path,
          reason,
        }),
        WRITE_MS,
      );
    } catch (error) {
      const why = message(error);
      return why.includes("folder-missing")
        ? "Not written: create the .sypi folder first (mkdir .sypi)."
        : `Not written: ${why}`;
    }
    state.reason = "";
    return `Allowlisted ${found.path} (${found.rule}): ${reason}`.slice(0, 400);
  }

  /** `secrets.scan`: a read-only table of masks, places and counts. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (tool !== TOOL) throw new Error("Unknown tool");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    const parsed = scanInput(input, config);
    return table(this.scanner.scan(config, parsed.source), parsed) as unknown as PluginHostJson;
  }

  /**
   * The turn is about to settle: warn the model once about each secret in the files it changed.
   * The warning names places and kinds only, so the secret does not reach the model a second time.
   */
  async settle(
    occurrenceId: string,
    input: PluginControllerInput,
  ): Promise<PluginControllerOutput> {
    const settled: PluginControllerOutput = { decision: "settle" };
    try {
      const config = await this.settings(occurrenceId, input.scope);
      if (!config.enabled || !config.guardOnSettle) return settled;
      const known = this.warned.get(input.scope.sessionId) ?? new Set<string>();
      this.warned.set(input.scope.sessionId, known);
      const fresh = this.scanner
        .changed(config)
        .filter((finding) => !known.has(`${finding.fingerprint}\0${finding.path}`));
      if (fresh.length === 0) return settled;
      for (const finding of fresh) known.add(`${finding.fingerprint}\0${finding.path}`);
      const listed = fresh
        .slice(0, config.guardMaxFindings)
        .map((finding) => `- ${placeOf(finding)}: ${finding.masked} (${finding.severity})`);
      const more = fresh.length - listed.length;
      return {
        decision: "continue",
        reason: `${fresh.length} possible secret${fresh.length === 1 ? "" : "s"} in changed files`,
        instruction: [
          "A scan of the files you changed found what looks like leaked credentials (values masked here):",
          ...listed,
          ...(more > 0 ? [`...and ${more} more.`] : []),
          "Take each out of the code: read it from the environment or a secret store, and do not write the value in your answer.",
          "If one is real, tell the user to rotate it. If one is a false positive, say so, then finish; the user can allowlist it in /secrets.",
        ].join("\n"),
      };
    } catch {
      return settled;
    }
  }
}
