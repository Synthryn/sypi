import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
} from "@synthryn/sypi/sdk/host";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** What the plugin asks the host for: admitted effects and the profile's package settings. */
export class Host {
  constructor(
    readonly instance: PluginHostInstance,
    readonly request: Request,
  ) {}

  /** Admits and runs one effect; aborting `signal` asks the host to cancel it. */
  async effect(
    occurrenceId: string,
    effect: PluginHostEffectSpec,
    remainingMs: number,
    signal?: AbortSignal,
  ) {
    const instanceId = this.instance.instanceId;
    const admitted = await this.request("host.effect.admit", {
      instanceId,
      occurrenceId,
      remainingMs,
      effect,
    });
    const cancel = () =>
      void this.request("host.effect.cancel", {
        instanceId,
        occurrenceId,
        actionId: admitted.actionId,
        reason: "user",
      }).catch(() => undefined);
    if (signal?.aborted) cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await this.request("host.effect.execute", {
        instanceId,
        occurrenceId,
        actionId: admitted.actionId,
        actionRevision: admitted.actionRevision,
        remainingMs: admitted.remainingMs,
      });
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  async configuration(occurrenceId: string): Promise<unknown> {
    const read = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    return read.configuration;
  }
}
