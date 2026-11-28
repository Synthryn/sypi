import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { argumentsOf, text } from "./args.ts";
import type { Configuration } from "./config.ts";
import { PadError, type Host } from "./host.ts";
import { resolve, writePad, type Mode } from "./ops.ts";
import type { Panel } from "./session.ts";
import type { Store } from "./store.ts";

type Json = PluginHostJson;
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
/** The one result shape of both tools. */
const result = (
  status: "done" | "failed",
  summary: string,
  more: { name?: string; text?: string; pads?: string[]; bytes?: number } = {},
): Json => ({
  status,
  summary: clip(summary, 500),
  name: more.name ?? "",
  text: clip(more.text ?? "", 12_000),
  truncated: (more.text ?? "").length > 12_000,
  pads: more.pads ?? [],
  bytes: more.bytes ?? 0,
});

/** The tools and the /pad commands; the panel and its buttons are `Panel`'s. */
export class Consumer {
  constructor(
    private readonly host: Host,
    private readonly store: Store,
    readonly panel: Panel,
  ) {}

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: Json,
  ): Promise<Json> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === "pad" || handlerId === "pad-add") {
      const said = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text ?? "";
      if (typeof said !== "string" || said.length > 14_000) throw new Error("Use /pad [name]");
      const done =
        handlerId === "pad"
          ? await this.panel.open(occurrenceId, scope, said)
          : await this.panel.capture(occurrenceId, scope, said);
      return { status: clip(done, 256) };
    }
    const config = await this.host.settings(occurrenceId, scope);
    try {
      if (handlerId === "pad.read") return this.read(input, config);
      if (handlerId === "pad.write") return await this.write(occurrenceId, scope, input, config);
    } catch (error) {
      if (!(error instanceof PadError)) throw error;
      return result("failed", error.message);
    }
    throw new Error("Unknown handler");
  }

  /** One pad's text, or the list of pads when no name is given. */
  private read(input: Json, config: Configuration): Json {
    if (!config.agentRead)
      throw new PadError("The user has turned off reading pads (setting agentRead).");
    const name = text(argumentsOf(input, ["name"]), "name").trim();
    const pads = this.store.all();
    const list = pads
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((pad) => `${pad.name} (${Buffer.byteLength(pad.text)} bytes)`);
    if (name === "")
      return result("done", `${pads.length} pad${pads.length === 1 ? "" : "s"}`, { pads: list });
    const found = resolve(pads, name);
    if (found === undefined)
      throw new PadError(
        `No pad “${name}”. Pads: ${list.length > 0 ? list.join(", ") : "none yet"}.`,
      );
    return result("done", `Read “${found.name}”.`, {
      name: found.name,
      text: found.text,
      bytes: Buffer.byteLength(found.text),
    });
  }

  private async write(
    occurrenceId: string,
    scope: PluginHostScope,
    input: Json,
    config: Configuration,
  ): Promise<Json> {
    if (!config.agentWrite)
      throw new PadError("The user has turned off writing pads (setting agentWrite).");
    const args = argumentsOf(input, ["name", "text", "mode"]);
    const mode = text(args, "mode") || "append";
    if (mode !== "append" && mode !== "replace") throw new PadError("mode is append or replace.");
    const done = writePad(
      this.store,
      config,
      text(args, "name", true),
      text(args, "text", true),
      mode satisfies Mode,
    );
    await this.panel.refresh(occurrenceId, scope, config);
    return result("done", done.summary, { name: done.name, bytes: done.bytes });
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    if (params.scope.profileId !== this.host.instance.profileId)
      throw new Error("Profile mismatch");
    return { status: await this.panel.action(params) };
  }
}
