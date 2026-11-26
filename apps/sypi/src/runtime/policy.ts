import type { SypiConfig } from "../config/schema.ts";
import type { RuntimePolicy } from "./connect-shared.ts";

/** What the runtime is told of the user's settings: it masks, resumes, falls back and edits by them. */
export function runtimePolicy(config: SypiConfig): RuntimePolicy {
  const { subscription: pause, redaction, subagents, edits, ask } = config;
  return {
    resumeJitterSeconds: pause.resumeJitterSeconds,
    unstatedBackoffSeconds: pause.unstatedBackoffSeconds,
    redaction: {
      transcript: redaction.transcript,
      log: redaction.log,
      patterns: redaction.patterns,
    },
    editFormats: { profiles: edits.profileFormats, models: edits.modelFormats },
    childFallbacks: Object.fromEntries(
      Object.entries(subagents.fallbacks).map(([role, chain]) => [
        role,
        chain.map((step) => ({ credentialReference: step.credential, modelReference: step.model })),
      ]),
    ),
    childParallel: subagents.parallel,
    ask: {
      enabled: ask.enabled,
      timeoutSeconds: ask.timeoutSeconds,
      unattendedMinutes: ask.unattendedMinutes,
    },
  };
}
