import {
  type PluginHostEffectSpec,
  type PluginHostInstance,
  type PluginHostMethodMap,
  type PluginHostScope,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import { settings, type Settings } from "./config.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** What survives a restart, per session: the auto switch and what the advisor has cost so far. */
export interface SessionState {
  /** `null`: never switched; the package setting decides. */
  auto: boolean | null;
  consults: number;
  /** Estimated tokens spent on questions, summaries and advice. */
  tokens: number;
}

const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

export function parseSession(value: unknown): SessionState {
  const entry =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    auto: typeof entry["auto"] === "boolean" ? entry["auto"] : null,
    consults: count(entry["consults"]),
    tokens: count(entry["tokens"]),
  };
}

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

  private key = (sessionId: string) => `advisor-${sessionId}`;

  async load(occurrenceId: string, sessionId: string) {
    const loaded = (await this.effect(occurrenceId, {
      kind: "state.read",
      key: this.key(sessionId),
    })) as { revision?: unknown; value?: unknown } | null;
    if (!loaded || !(loaded.revision === null || typeof loaded.revision === "string"))
      throw new Error("Invalid state response");
    return {
      state: loaded.revision === null ? parseSession(null) : parseSession(loaded.value),
      revision: loaded.revision,
    };
  }

  /** Read-modify-write; a lost race re-reads and retries twice. */
  async update(
    occurrenceId: string,
    sessionId: string,
    change: (state: SessionState) => void,
  ): Promise<SessionState> {
    for (let attempt = 0; ; attempt++) {
      const { state, revision } = await this.load(occurrenceId, sessionId);
      change(state);
      try {
        await this.effect(occurrenceId, {
          kind: "state.compare-exchange",
          key: this.key(sessionId),
          expectedRevision: revision,
          value: toHostJson(state),
        });
        return state;
      } catch (error) {
        if (attempt >= 2) throw error;
      }
    }
  }
}
