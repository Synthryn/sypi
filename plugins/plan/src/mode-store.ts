import {
  type PluginHostEffectSpec,
  type PluginHostInstance,
  type PluginHostMethodMap,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import { autosaveDir } from "./autosave.ts";
import { enter, OFF, parseMode, type Mode } from "./mode.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** Runs one admitted effect of an invocation and returns its value, or fails with why it did not complete. */
export class Effects {
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
  ) {}
  async run(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs = 5000) {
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
  private async setting(occurrenceId: string, key: string): Promise<unknown> {
    const { configuration } = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    return configuration && typeof configuration === "object" && !Array.isArray(configuration)
      ? (configuration as Record<string, unknown>)[key]
      : undefined;
  }
  /** Whether a session with no recorded mode starts in plan mode (the package setting). */
  async startInPlanMode(occurrenceId: string): Promise<boolean> {
    const value = await this.setting(occurrenceId, "startInPlanMode");
    if (value !== undefined && typeof value !== "boolean")
      throw new Error("Invalid plan configuration");
    return value === true;
  }
  /** Whether a submitted plan is approved at once, without waiting for the user (the `autoApprove` setting). */
  async autoApprove(occurrenceId: string): Promise<boolean> {
    const value = await this.setting(occurrenceId, "autoApprove");
    if (value !== undefined && typeof value !== "boolean")
      throw new Error("Invalid plan configuration");
    return value === true;
  }
  /** The workspace folder plans are saved in while the `autosave` setting is on; `undefined` while it is off. */
  async autosave(occurrenceId: string): Promise<string | undefined> {
    const on = await this.setting(occurrenceId, "autosave");
    if (on !== undefined && typeof on !== "boolean") throw new Error("Invalid plan configuration");
    return on === true ? autosaveDir(await this.setting(occurrenceId, "autosaveDir")) : undefined;
  }
}

interface Entry {
  readonly mode: Mode;
  readonly revision: string | null;
}

/**
 * The plan mode of each session, durable in package state (one key per session) and cached here:
 * this process is the only writer, so the cache is current until a write is refused.
 */
export class ModeStore {
  private readonly cache = new Map<string, Entry>();
  constructor(private readonly effects: Effects) {}

  private async read(occurrenceId: string, sessionId: string): Promise<Entry> {
    const loaded = (await this.effects.run(occurrenceId, {
      kind: "state.read",
      key: `mode-${sessionId}`,
    })) as { revision?: unknown; value?: unknown } | null;
    if (!loaded || !(loaded.revision === null || typeof loaded.revision === "string"))
      throw new Error("Invalid state response");
    const entry = {
      mode:
        loaded.revision !== null
          ? parseMode(loaded.value)
          : (await this.effects.startInPlanMode(occurrenceId))
            ? enter(OFF)
            : OFF,
      revision: loaded.revision,
    };
    this.cache.set(sessionId, entry);
    return entry;
  }

  autoApprove = (occurrenceId: string) => this.effects.autoApprove(occurrenceId);

  async load(occurrenceId: string, sessionId: string): Promise<Mode> {
    return (this.cache.get(sessionId) ?? (await this.read(occurrenceId, sessionId))).mode;
  }

  /** Applies `change` to the session's mode and stores it; a lost race re-reads and retries twice. */
  async update(
    occurrenceId: string,
    sessionId: string,
    change: (mode: Mode) => Mode,
  ): Promise<Mode> {
    for (let attempt = 0; ; attempt++) {
      const entry = this.cache.get(sessionId) ?? (await this.read(occurrenceId, sessionId));
      const mode = change(entry.mode);
      if (mode === entry.mode) return mode;
      try {
        const stored = (await this.effects.run(occurrenceId, {
          kind: "state.compare-exchange",
          key: `mode-${sessionId}`,
          expectedRevision: entry.revision,
          value: toHostJson(mode),
        })) as { revision?: unknown } | null;
        if (typeof stored?.revision !== "string") throw new Error("Invalid state response");
        this.cache.set(sessionId, { mode, revision: stored.revision });
        return mode;
      } catch (error) {
        this.cache.delete(sessionId);
        if (attempt >= 2) throw error;
      }
    }
  }
}
