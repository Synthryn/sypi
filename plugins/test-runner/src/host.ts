import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { settings, type Settings } from "./config.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export class Host {
  private readonly cache = new Map<string, Settings>();

  constructor(
    readonly instance: PluginHostInstance,
    readonly request: Request,
  ) {}

  async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs = 5000) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }

  /**
   * The program and arguments to start instead of `argv`: the person's command rules applied,
   * approval asked and their sandbox wrapped round it.
   */
  async command(
    occurrenceId: string,
    argv: readonly string[],
    cwd: string,
  ): Promise<readonly string[]> {
    const value = (await this.effect(
      occurrenceId,
      { kind: "command.prepare", argv, cwd },
      120_000,
    )) as { executable: string; argv: string[] };
    return [value.executable, ...value.argv];
  }

  /** The admitted profile's package settings; a mismatch with the run's revision is refused. */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Settings> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    const known = this.cache.get(key);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const parsed = settings(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }
}
