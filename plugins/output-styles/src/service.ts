import { join } from "node:path";
import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import type { Style } from "./builtin.ts";
import type { Configuration } from "./config.ts";
import type { Host } from "./host.ts";
import { panelChildren, PREVIEW, segmentText, USE } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import type { Selection } from "./selection.ts";
import { instructionOf, loadStyles } from "./styles.ts";

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };
const UNCHANGED: Outcome = { status: "unchanged" };

/** Per-session response styles: the instruction added to each request, the picker panel and the status segment. */
export class Styles {
  private readonly previewing = new Map<string, string>();
  constructor(
    private readonly host: Host,
    private readonly selection: Selection,
    private readonly publisher: Publisher,
    private readonly dataDirectory: string,
  ) {}

  private catalog(config: Configuration) {
    return loadStyles(config, join(this.dataDirectory, "styles"));
  }

  /** The session's style: its pick, else the profile's default, else the plain "default" style. */
  private active(config: Configuration, styles: readonly Style[], sessionId: string): Style {
    const wanted = this.selection.get(sessionId) ?? config.defaultStyle;
    const found = styles.find((style) => style.name === wanted);
    return found ?? (styles.find((style) => style.name === "default") as Style);
  }

  private status(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const style = this.active(config, this.catalog(config).styles, scope.sessionId);
    const shown = config.statusSegment && (style.name !== "default" || config.showDefaultInStatus);
    return this.publisher.status(occurrenceId, scope, shown ? segmentText(config, style.name) : "");
  }

  /** `message.before_request` keeps the status line current; `model.before_request` adds the instruction. */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    try {
      const config = await this.host.settings(occurrenceId, input.scope);
      if (input.phase === "message.before_request") {
        await this.status(occurrenceId, input.scope, config);
        return UNCHANGED;
      }
      if (input.phase !== "model.before_request") return UNCHANGED;
      const style = this.active(config, this.catalog(config).styles, input.scope.sessionId);
      const instruction = instructionOf(style);
      if (
        instruction === undefined ||
        input.instructions.length >= 128 ||
        input.instructions.includes(instruction)
      )
        return UNCHANGED;
      return { status: "replaced", value: { instructions: [...input.instructions, instruction] } };
    } catch (error) {
      process.stderr.write(`output-styles: hook: ${String(error).slice(0, 300)}\n`);
      return UNCHANGED;
    }
  }

  private async show(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
  ) {
    const { styles, problems } = this.catalog(config);
    const active = this.active(config, styles, scope.sessionId);
    const view = {
      config,
      styles,
      active: active.name,
      previewing: this.previewing.get(scope.sessionId) ?? active.name,
      problems,
      notice,
    };
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren(view),
      notice || `Response style: ${active.name}`,
    );
    await this.status(occurrenceId, scope, config);
    return { status: notice === "" ? "shown" : notice.slice(0, 256) };
  }

  private use(config: Configuration, scope: PluginHostScope, name: string): string {
    const found = this.catalog(config).styles.find((style) => style.name === name);
    if (!found) return `No style named "${name}".`;
    this.selection.set(scope.sessionId, found.name);
    this.previewing.set(scope.sessionId, found.name);
    return found.name === "default"
      ? "Back to the model's own style."
      : `Using the ${found.name} style from the next message.`;
  }

  /** `/style` opens the picker; `/style <name>` switches this session to that style. */
  async command(occurrenceId: string, scope: PluginHostScope, said: string) {
    const config = await this.host.settings(occurrenceId, scope);
    const name = said.trim().toLowerCase();
    return this.show(occurrenceId, scope, config, name === "" ? "" : this.use(config, scope, name));
  }

  /** A press in the picker: Use switches the style, Preview shows its instructions. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    const config = await this.host.settings(occurrenceId, scope);
    let notice = "That action is no longer available.";
    if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId.startsWith(USE)) notice = this.use(config, scope, nodeId.slice(USE.length));
    else if (nodeId.startsWith(PREVIEW)) {
      this.previewing.set(scope.sessionId, nodeId.slice(PREVIEW.length));
      notice = "";
    }
    return this.show(occurrenceId, scope, config, notice);
  }
}
