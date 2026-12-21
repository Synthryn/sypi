import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import type { Draft } from "./draft.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal or failure with words the person or the model can act on. */
export class DocsError extends Error {}

/** What the plugin asks the host for: admitted effects and the package settings. */
export class Host {
  private readonly cache = new Map<string, Configuration>();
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
    return this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
  }

  /** The admitted profile's package settings, read once per configuration revision. */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    const known = this.cache.get(key);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new DocsError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }

  /** Asks the host to write a draft: the person sees the diff and approves or declines. */
  async write(
    occurrenceId: string,
    draft: Draft,
  ): Promise<{ status: "written" | "declined"; reason: string }> {
    if (draft.problem !== "") throw new DocsError(draft.problem);
    const result = await this.effect(
      occurrenceId,
      {
        kind: "workspace.write",
        path: draft.path,
        expectedDigest: draft.digest,
        newText: draft.after,
      },
      120_000,
    );
    return result.status === "completed"
      ? { status: "written", reason: "" }
      : {
          status: "declined",
          reason: `${result.status}${result.reason ? ` (${result.reason})` : ""}`,
        };
  }
}
