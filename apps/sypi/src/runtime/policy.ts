import type { SypiConfig } from "../config/schema.ts";
import type { SettingCatalogEntry } from "../../../../packages/protocol/src/setting-protection.ts";
import type { Store } from "../state/create-store.ts";
import type { RuntimePolicy } from "./connect-shared.ts";
import type { ClientStore } from "../state/client-store.ts";
import { postNotice } from "../state/notice.ts";
import type { ControlResult } from "./control.ts";

/** What the runtime is told of the user's settings: it masks, resumes, falls back and edits by them. */
export function runtimePolicy(
  config: SypiConfig,
  catalog: readonly SettingCatalogEntry[],
): RuntimePolicy {
  const { subscription: pause, redaction, subagents, edits, ask, approvals, addresses } = config;
  const { transport, mcp } = config;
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
    editFormats: {
      profiles: edits.profileFormats,
      models: edits.modelFormats,
      readLineNumbers: edits.readLineNumbers,
    },
    childFallbacks: Object.fromEntries(
      Object.entries(subagents.fallbacks).map(([role, chain]) => [
        role,
        chain.map((step) => ({ credentialReference: step.credential, modelReference: step.model })),
      ]),
    ),
    modelRoles: Object.fromEntries(
      Object.entries(modelRoles.roles).map(([role, bound]) => [
        role,
        {
          credentialReference: bound.credential,
          modelReference: bound.model,
          ...(bound.effort === "" ? {} : { effort: bound.effort }),
        },
      ]),
    ),
    modelRequest: config.models.requestTuning,
    childParallel: subagents.parallel,
    childWork: {
      worktreeBase: subagents.worktreeBase,
      branchPrefix: subagents.branchPrefix,
      keepWorktrees: subagents.worktreeOnExit === "keep-all",
      isolation: subagents.isolation,
      autoApply: subagents.autoApply,
      maxRuntimeSeconds: subagents.maxRuntimeSeconds,
    },
    providerRetry: transport.retry,
    providerStall: {
      firstEventMs: transport.streamFirstEventTimeoutSeconds * 1000,
      idleMs: transport.streamIdleTimeoutSeconds * 1000,
    },
    providerMaxInFlight: transport.maxInFlight,
    pluginToolDeadlines: {
      toolMs: transport.toolTimeoutSeconds * 1000,
      userWaitMs: transport.consentWaitMinutes * 60_000,
      ...(transport.pluginDeadlineSeconds === 0
        ? {}
        : { maxMs: transport.pluginDeadlineSeconds * 1000 }),
    },
    mcpBudget: {
      connectMs: mcp.connectTimeoutSeconds * 1000,
      sessionMs: mcp.sessionMinutes * 60_000,
    },
    approvals: { unattendedMinutes: approvals.unattendedMinutes },
    addresses: {
      modelWrites: addresses.modelWrites === "allowed",
      replyPerMinute: addresses.replyPerMinute,
      settingsWrites: addresses.settingsWrites === "ask",
      settingApprovalSeconds: addresses.settingApprovalSeconds,
      settingMaxValueChars: addresses.settingMaxValueChars,
      settings: catalog,
    },
    ask: {
      enabled: ask.enabled,
      timeoutSeconds: ask.timeoutSeconds,
      unattendedMinutes: ask.unattendedMinutes,
    },
  };
}

/**
 * Tells the runtime the policy now and again whenever the settings change it. A policy the runtime
 * refuses is reported and sent again with the next change, since the runtime still holds the old one.
 */
export function followRuntimePolicy(
  session: { setPolicy(policy: RuntimePolicy): Promise<ControlResult> },
  config: Store<SypiConfig>,
  client: ClientStore,
  catalog: () => readonly SettingCatalogEntry[],
): () => void {
  let sent = "";
  let sending = false;
  let changedWhileSending = false;
  const push = (): void => {
    // One policy at a time: it carries the whole settings catalog, and pushes sent back to back
    // would pile up past what the connection buffers and cost the runtime connection.
    if (sending) {
      changedWhileSending = true;
      return;
    }
    const policy = runtimePolicy(config.get(), catalog());
    const key = JSON.stringify(policy);
    if (key === sent) return;
    sent = key;
    sending = true;
    void session
      .setPolicy(policy)
      .then((result) => {
        if (!result.ok) {
          if (sent === key) sent = "";
          postNotice(
            client,
            `The runtime refused the settings it masks and resumes by: ${result.reason}`,
          );
        }
        return result.ok;
      })
      .finally(() => {
        sending = false;
        if (!changedWhileSending) return;
        changedWhileSending = false;
        push();
      });
  };
  push();
  return config.subscribe(push);
}
