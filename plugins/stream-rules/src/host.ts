import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { settings, type Settings } from "./rules.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export class Host {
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

  /** The fast model's answer to a question; rejects after `ms` so the caller can act without it. */
  async ask(occurrenceId: string, text: string, ms: number): Promise<string> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const value = await Promise.race([
        this.effect(
          occurrenceId,
          { kind: "model.background", text, role: "fast", maxOutputTokens: 8 },
          ms,
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("The judge timed out")), ms);
        }),
      ]);
      const answer = (value as { text?: unknown } | null)?.text;
      if (typeof answer !== "string") throw new Error("The judge gave no text");
      return answer;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The admitted profile's package settings; a mismatch with the run's revision is refused. */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Settings> {
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    return settings(captured.configuration);
  }
}
