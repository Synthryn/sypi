import type { SypiConfig } from "../config/schema.ts";
import type { Store } from "../state/create-store.ts";
import type { RuntimePolicy } from "./connect-shared.ts";

/** What the runtime is told of the user's settings: it masks, resumes, falls back and edits by them. */
export function runtimePolicy(config: SypiConfig): RuntimePolicy {
  const { subscription: pause, redaction, subagents, edits, ask, approvals } = config;
  const { modelRoles } = config;
  return {
    resumeJitterSeconds: pause.resumeJitterSeconds,
    unstatedBackoffSeconds: pause.unstatedBackoffSeconds,
    redaction: {
      transcript: redaction.transcript,
      log: redaction.log,
      patterns: redaction.patterns,
      secretFiles: redaction.secretFiles,
    },
    editFormats: { profiles: edits.profileFormats, models: edits.modelFormats },
    childFallbacks: Object.fromEntries(
      Object.entries(subagents.fallbacks).map(([role, chain]) => [
        role,
        chain.map((step) => ({ credentialReference: step.credential, modelReference: step.model })),
      ]),
    ),
    modelRoles: Object.fromEntries(
      Object.entries(modelRoles.roles).map(([role, bound]) => [
        role,
        { credentialReference: bound.credential, modelReference: bound.model },
      ]),
    ),
    childParallel: subagents.parallel,
    approvals: { unattendedMinutes: approvals.unattendedMinutes },
    ask: {
      enabled: ask.enabled,
      timeoutSeconds: ask.timeoutSeconds,
      unattendedMinutes: ask.unattendedMinutes,
    },
  };
}

/** Tells the runtime the policy now and again whenever the settings change it. */
export function followRuntimePolicy(
  session: { setPolicy(policy: RuntimePolicy): Promise<unknown> },
  config: Store<SypiConfig>,
): () => void {
  let sent = "";
  const push = (): void => {
    const policy = runtimePolicy(config.get());
    const key = JSON.stringify(policy);
    if (key === sent) return;
    sent = key;
    void session.setPolicy(policy);
  };
  push();
  return config.subscribe(push);
}
