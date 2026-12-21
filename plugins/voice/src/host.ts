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

export const AUTOS = ["replies", "approvals", "finished"] as const;
export type Auto = (typeof AUTOS)[number];

/** What survives a restart, per session: the auto-speak switches. `null` means the package setting decides. */
export type SessionState = Record<Auto, boolean | null>;

export function parseSession(value: unknown): SessionState {
  const entry =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const read = (key: Auto) => (typeof entry[key] === "boolean" ? entry[key] : null);
  return { replies: read("replies"), approvals: read("approvals"), finished: read("finished") };
}

/** The package setting, unless this session was switched. */
export function effective(config: Settings, state: SessionState): Record<Auto, boolean> {
  return {
    replies: state.replies ?? config.autoReplies,
    approvals: state.approvals ?? config.autoApprovals,
    finished: state.finished ?? config.autoFinished,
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
  async settings(occurrenceId: string, configRevision: string): Promise<Settings> {
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== configRevision)
      throw new Error("Admitted configuration revision mismatch");
    return settings(captured.configuration);
  }

  private key = (sessionId: string) => `voice-${sessionId}`;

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
    scope: PluginHostScope,
    change: (state: SessionState) => void,
  ): Promise<SessionState> {
    for (let attempt = 0; ; attempt++) {
      const { state, revision } = await this.load(occurrenceId, scope.sessionId);
      change(state);
      try {
        await this.effect(occurrenceId, {
          kind: "state.compare-exchange",
          key: this.key(scope.sessionId),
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
