import type { PluginHostInstance, PluginHostMethodMap } from "@synthryn/sypi/sdk/host";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** What a nested call came back as, whatever the host did. */
export interface Outcome {
  readonly status: string;
  readonly text: string;
}
const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;

/** What the plugin asks the host for: its own settings and one nested tool call at a time. */
export class Host {
  constructor(
    readonly instance: PluginHostInstance,
    readonly request: Request,
  ) {}

  async configuration(occurrenceId: string): Promise<unknown> {
    const read = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    return read.configuration;
  }

  /** One call of a session tool; a stop from `signal` cancels it at the host. */
  async nested(
    occurrenceId: string,
    name: string,
    argumentsJson: string,
    signal: AbortSignal,
  ): Promise<Outcome> {
    const instanceId = this.instance.instanceId;
    const admitted = await this.request("host.effect.admit", {
      instanceId,
      occurrenceId,
      remainingMs: 120000,
      effect: { kind: "tool.nested", name, argumentsJson },
    });
    const stop = () =>
      void this.request("host.effect.cancel", {
        instanceId,
        occurrenceId,
        actionId: admitted.actionId,
        reason: "user",
      }).catch(() => undefined);
    signal.addEventListener("abort", stop, { once: true });
    try {
      const done = await this.request("host.effect.execute", {
        instanceId,
        occurrenceId,
        actionId: admitted.actionId,
        actionRevision: admitted.actionRevision,
        remainingMs: admitted.remainingMs,
      }).catch((error: unknown) => {
        // No answer: stop the action so the command cannot start after this call has reported failure.
        stop();
        throw error;
      });
      const text = field(done.value, "text");
      return done.status === "completed" && typeof text === "string"
        ? { status: String(field(done.value, "status")), text }
        : {
            status: done.status === "refused" ? "denied" : "failed",
            text: done.reason ?? done.status,
          };
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
}
