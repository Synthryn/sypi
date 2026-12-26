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

  /** What to start instead of `argv`: the person's command rules applied, their sandbox round it. */
  async command(
    occurrenceId: string,
    argv: readonly string[],
    cwd: string,
    signal: AbortSignal,
  ): Promise<readonly string[]> {
    const effect = { kind: "command.prepare", argv, cwd } as const;
    const result = await this.effect(occurrenceId, effect, 120_000, signal);
    if (result.status !== "completed") throw new Error(result.reason ?? result.status);
    const value = result.value as { executable: string; argv: string[] };
    return [value.executable, ...value.argv];
  }

  async configuration(occurrenceId: string): Promise<unknown> {
    const read = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    return read.configuration;
  }
}
