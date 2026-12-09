import { EffectRefusal, type EffectBackend } from "./effects.ts";
import type { PluginSessionIdentity } from "./host-services.ts";

/** What the application does to the session a package's call belongs to. */
export interface SessionControlPorts {
  /** Compacts the session at its next request; false when the session is not open. */
  compact(request: {
    readonly identity: PluginSessionIdentity;
    readonly instructions: string;
  }): boolean;
  /** The session's title; empty when it has none. */
  title(identity: PluginSessionIdentity): Promise<string>;
  /** Replaces the title; false when the session has no saved messages yet. */
  rename(request: {
    readonly identity: PluginSessionIdentity;
    readonly name: string;
  }): Promise<boolean>;
}

/** `session.compact`: stages a compaction of the calling session; the package never sees the summary. */
export function createSessionCompactBackend(ports: SessionControlPorts): EffectBackend {
  return {
    capMs: 5000,
    async prepare(effect, context) {
      if (effect.kind !== "session.compact") throw new EffectRefusal("unavailable");
      const identity = context.occurrence.identity;
      if (!identity) throw new EffectRefusal("not-authorized");
      return {
        dispatch: () => {
          const staged = ports.compact({
            identity,
            instructions: effect.instructions?.trim() ?? "",
          });
          return Promise.resolve({ status: staged ? "requested" : "unavailable" });
        },
        release() {},
      };
    },
  };
}

/** `session.name`: reads or sets the title of the calling session, never another one. */
export function createSessionNameBackend(ports: SessionControlPorts): EffectBackend {
  return {
    capMs: 10_000,
    async prepare(effect, context) {
      if (effect.kind !== "session.name") throw new EffectRefusal("unavailable");
      const identity = context.occurrence.identity;
      if (!identity) throw new EffectRefusal("not-authorized");
      return {
        dispatch: async () => {
          if (effect.name === undefined) return { text: await ports.title(identity) };
          const renamed = await ports.rename({ identity, name: effect.name });
          return { status: renamed ? "requested" : "unavailable" };
        },
        release() {},
      };
    },
  };
}
