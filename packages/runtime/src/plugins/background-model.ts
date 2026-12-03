import type { ModelRole } from "../../../protocol/src/model-controls.ts";
import type { PluginHostEffectSpec } from "../../../protocol/src/plugin-host-contract.ts";
import { EffectCancellation, EffectFailure, EffectRefusal, type EffectBackend } from "./effects.ts";

/** What the person allows background model calls from packages, as the runtime was launched. */
export interface BackgroundModelPolicy {
  /** Offline mode: no package may reach a model on its own. */
  readonly offline: boolean;
  /** Largest answer one call may ask for; 0 turns background calls off. */
  readonly maxOutputTokens: number;
  /** Longest one call may take. */
  readonly timeoutMs: number;
}

export type BackgroundAnswer =
  | { readonly status: "answered"; readonly text: string }
  | { readonly status: "cancelled" }
  | { readonly status: "failed"; readonly reason: string };

/** What the application does for background calls: one tool-less, journal-less request to a role's model. */
export interface BackgroundModelPorts {
  readonly ask: (request: {
    readonly profileId: string;
    readonly role: ModelRole;
    readonly text: string;
    readonly maxOutputTokens: number;
    readonly signal: AbortSignal;
  }) => Promise<BackgroundAnswer>;
}

const DEFAULT: BackgroundModelPolicy = { offline: false, maxOutputTokens: 256, timeoutMs: 20_000 };
let policy: BackgroundModelPolicy = DEFAULT;
/** Applies the launch tuning; absent fields keep the defaults. */
export function configureBackgroundModel(tuning: {
  readonly backgroundModelOffline?: boolean;
  readonly backgroundModelTokens?: number;
  readonly backgroundModelSeconds?: number;
}): void {
  policy = {
    offline: tuning.backgroundModelOffline ?? DEFAULT.offline,
    maxOutputTokens: tuning.backgroundModelTokens ?? DEFAULT.maxOutputTokens,
    timeoutMs:
      tuning.backgroundModelSeconds === undefined
        ? DEFAULT.timeoutMs
        : tuning.backgroundModelSeconds * 1000,
  };
}

/**
 * `model.background`: a read-only answer from a role's model (default `fast`) for a package's
 * observer, command or tool. No tools, no conversation, no journal record. Refused offline and
 * when the output budget is 0; the answer is cut to the token cap and the call to the time cap.
 */
export function createBackgroundModelBackend(ports: BackgroundModelPorts): EffectBackend {
  return {
    capMs: 120_000,
    async prepare(effect: PluginHostEffectSpec, context) {
      if (effect.kind !== "model.background") throw new EffectRefusal("unavailable");
      const { offline, maxOutputTokens, timeoutMs } = policy;
      if (offline) throw new EffectRefusal("not-authorized", "offline");
      if (maxOutputTokens <= 0) throw new EffectRefusal("limit-exceeded");
      return {
        dispatch: async () => {
          context.assertCurrent();
          const answer = await ports.ask({
            profileId: context.occurrence.instance.profileId,
            role: effect.role ?? "fast",
            text: effect.text,
            maxOutputTokens: Math.min(effect.maxOutputTokens ?? maxOutputTokens, maxOutputTokens),
            signal: AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)]),
          });
          context.assertCurrent();
          if (answer.status === "answered") return { text: answer.text };
          if (answer.status === "cancelled") throw new EffectCancellation("cancelled");
          throw new EffectFailure({ effects: "known", reason: answer.reason.slice(0, 256) });
        },
        release() {},
      };
    },
  };
}
