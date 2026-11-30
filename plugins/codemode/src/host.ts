import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostToolCatalogValue,
  PluginHostToolNestedValue,
} from "sypi/sdk/host";
import type { ToolEntry } from "./catalog.ts";
import type { ToolOutcome } from "./outcome.ts";
import type { Schema } from "./schema.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** What the plugin asks the host for: the run's tools, calls to them, and its own settings. */
export class Host {
  readonly instance: PluginHostInstance;
  readonly request: Request;
  constructor(instance: PluginHostInstance, request: Request) {
    this.instance = instance;
    this.request = request;
  }

  /** Admits and runs one effect; a stop from `signal` cancels it at the host. */
  private async effect(occurrenceId: string, effect: PluginHostEffectSpec, signal?: AbortSignal) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 120000,
      effect,
    });
    const stop = () =>
      void this.request("host.effect.cancel", {
        instanceId: this.instance.instanceId,
        occurrenceId,
        actionId: admitted.actionId,
        reason: "user",
      }).catch(() => undefined);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      return await this.request("host.effect.execute", {
        instanceId: this.instance.instanceId,
        occurrenceId,
        actionId: admitted.actionId,
        actionRevision: admitted.actionRevision,
        remainingMs: admitted.remainingMs,
      });
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  async configuration(occurrenceId: string): Promise<unknown> {
    const read = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    return read.configuration;
  }

  /** The tools of this run other than this package's own; `selected` says the package's tool is among them. */
  async catalog(
    occurrenceId: string,
  ): Promise<{ selected: boolean; tools: ToolEntry[] } | undefined> {
    const done = await this.effect(occurrenceId, { kind: "tool.catalog" });
    if (done.status !== "completed") return undefined;
    const value = done.value as unknown as PluginHostToolCatalogValue;
    return {
      selected: value.selected,
      tools: value.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        schema: parse(tool.schema),
      })),
    };
  }

  /** One nested call: whatever the host did, as an outcome the program can read. */
  async nested(
    occurrenceId: string,
    name: string,
    argumentsJson: string,
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    if (argumentsJson.length > 32000)
      return { status: "invalid", text: "The call's arguments are larger than 32000 characters" };
    const done = await this.effect(
      occurrenceId,
      { kind: "tool.nested", name, argumentsJson },
      signal,
    );
    if (done.status === "completed") return done.value as unknown as PluginHostNested;
    const why = done.reason ?? done.status;
    return {
      status:
        done.status === "refused"
          ? "denied"
          : done.status === "cancelled"
            ? "cancelled"
            : done.status === "unknown"
              ? "unknown"
              : "failed",
      text: why,
    };
  }
}
type PluginHostNested = PluginHostToolNestedValue;
const parse = (text: string): Schema | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Schema)
      : undefined;
  } catch {
    return undefined;
  }
};
