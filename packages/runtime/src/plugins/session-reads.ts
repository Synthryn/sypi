import type {
  PluginHostEffectSpec,
  PluginHostSessionListValue,
  PluginHostSessionTranscriptValue,
} from "../../../protocol/src/plugin-host-contract.ts";
import { EffectRefusal, type EffectBackend } from "./effects.ts";

const DEFAULT_LIST = 16;
const DEFAULT_CHARS = 8000;

/** What the application reads from its history for packages; it only ever sees the calling profile's id. */
export interface SessionReadPorts {
  list(request: {
    readonly profileId: string;
    readonly limit: number;
  }): Promise<PluginHostSessionListValue["sessions"]>;
  /** `undefined` when the session does not exist or holds nothing of this profile's. */
  read(request: {
    readonly profileId: string;
    readonly sessionId: string;
    readonly maxChars: number;
  }): Promise<Omit<PluginHostSessionTranscriptValue, "sessionId"> | undefined>;
}

/**
 * `session.read`: a read-only look at past sessions of the package's own profile: a listing, or one
 * session's user and assistant text cut to a cap. The profile is the calling instance's, never a
 * parameter, so another profile's session reads as refused, exactly like one that does not exist.
 */
export function createSessionReadBackend(ports: SessionReadPorts): EffectBackend {
  return {
    capMs: 20_000,
    async prepare(effect: PluginHostEffectSpec, context) {
      if (effect.kind !== "session.read") throw new EffectRefusal("unavailable");
      const { profileId } = context.occurrence.instance;
      return {
        dispatch: async () => {
          context.assertCurrent();
          if (effect.sessionId === undefined) {
            const sessions = await ports.list({ profileId, limit: effect.limit ?? DEFAULT_LIST });
            context.assertCurrent();
            return { sessions };
          }
          const transcript = await ports.read({
            profileId,
            sessionId: effect.sessionId,
            maxChars: effect.maxChars ?? DEFAULT_CHARS,
          });
          context.assertCurrent();
          if (!transcript) throw new EffectRefusal("not-authorized");
          return { sessionId: effect.sessionId, ...transcript };
        },
        release() {},
      };
    },
  };
}
