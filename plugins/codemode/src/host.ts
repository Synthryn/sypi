import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
} from "@synthryn/sypi/sdk/host";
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
    const selected = field(done.value, "selected");
    const listed = field(done.value, "tools");
    if (typeof selected !== "boolean" || !Array.isArray(listed)) return undefined;
    return {
      selected,
      tools: listed.flatMap((tool: unknown) => {
        const name = field(tool, "name");
        const description = field(tool, "description");
        const schema = field(tool, "schema");
        return typeof name === "string" &&
          typeof description === "string" &&
          typeof schema === "string"
          ? [{ name, description, schema: parse(schema) }]
          : [];
      }),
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
    if (done.status === "completed") {
      const status = STATUSES.find((known) => known === field(done.value, "status"));
      const text = field(done.value, "text");
      return status && typeof text === "string"
        ? { status, text }
        : { status: "failed", text: "The host returned an unreadable result" };
    }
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
const STATUSES: readonly ToolOutcome["status"][] = [
  "completed",
  "denied",
  "failed",
  "cancelled",
  "unknown",
  "invalid",
];
const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
const parse = (text: string): Schema | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : undefined;
  } catch {
    return undefined;
  }
};
