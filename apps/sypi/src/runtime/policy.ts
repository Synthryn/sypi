import { liveTuningOf } from "../../../../packages/runtime/src/live-tuning-keys.ts";
import { childDelegationPolicy } from "./child-delegation.ts";
import { fallbackChainsPolicy } from "./fallback-chains.ts";
import type { SypiConfig } from "../config/schema.ts";
import {
  MAX_CATALOG_ENTRIES,
  type SettingCatalogEntry,
  type SettingSource,
} from "../../../../packages/protocol/src/setting-protection.ts";
import {
  catalogRevision,
  pluginCatalog,
  settingCatalog,
  toWire,
  valueOf,
  withinBudget,
  type PluginSettingsPackage,
} from "../config/catalog.ts";
import type { SettingsRegistry } from "../config/registry.ts";
import type { Settings } from "../config/settings.ts";
import { savedOf } from "../features/plugin-settings/model.ts";
import * as helpers from "../features/composer/helper-models.ts";
import type { ExtensionsSource } from "./extensions.ts";
import type { ProfileEditorSource } from "./profile-editor.ts";
import type { Store } from "../state/create-store.ts";
import { record, type PolicyResult, type RuntimePolicy } from "./connect-shared.ts";
import { failure } from "./control.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { ClientStore } from "../state/client-store.ts";
import { postNotice } from "../state/notice.ts";

/** What the runtime is told of the user's settings: it masks, resumes, falls back and edits by them. */
export function runtimePolicy(config: SypiConfig): RuntimePolicy {
  const { subscription: pause, redaction, subagents, edits, ask, approvals, addresses } = config;
  const { transport, mcp, modelRoles, runtime } = config;
  return {
    resumeJitterSeconds: pause.resumeJitterSeconds,
    unstatedBackoffSeconds: pause.unstatedBackoffSeconds,
    usageRefreshSeconds: pause.usageRefreshSeconds,
    redaction: {
      transcript: redaction.transcript,
      log: redaction.log,
      patterns: redaction.patterns,
      secretFiles: redaction.secretFiles,
      heldMinLength: redaction.heldMinLength,
      storedSecrets: redaction.storedSecrets,
    },
    editFormats: {
      profiles: edits.profileFormats,
      models: edits.modelFormats,
      readLineNumbers: edits.readLineNumbers,
      enabled: edits.enabled,
      fuzzy: edits.fuzzy,
      requireRead: edits.requireRead,
      generatedNudge: edits.generatedNudge,
      generatedBlock: edits.generatedBlock,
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
    disabledProviders: config.models.disabledProviders,
    modelSources: config.models.sources,
    customProviders: transport.customProviders,
    modelFallback: {
      chain: config.models.fallbackChain.map((step) => ({
        credentialReference: step.credential,
        modelReference: step.model,
      })),
      ...fallbackChainsPolicy(config.models),
      ...(modelRoles.localRoles.length === 0
        ? {}
        : { localRoles: modelRoles.localRoles, localAllowRemote: modelRoles.allowRemoteLocal }),
      revert: config.models.fallbackRevert,
      on: config.models.fallbackOn,
      ...(config.models.accountRouting === "on" || config.models.accountSelection === "headroom"
        ? {
            quota: {
              reservePct: config.models.accountReservePct,
              ...(config.models.accountSelection === "headroom"
                ? { select: "headroom" as const }
                : {}),
              accounts: config.models.accountPolicies.map((account) => ({
                credentialReference: account.credential,
                priority: account.priority,
                disabled: account.disabled,
                ...(account.reserve === undefined ? {} : { reservePct: account.reserve }),
              })),
            },
          }
        : {}),
    },
    childParallel: subagents.parallel,
    childWork: {
      worktreeBase: subagents.worktreeBase,
      branchPrefix: subagents.branchPrefix,
      keepWorktrees: subagents.worktreeOnExit === "keep-all",
      isolation: subagents.isolation,
      autoApply: subagents.autoApply,
      maxRuntimeSeconds: subagents.maxRuntimeSeconds,
    },
    childDelegation: childDelegationPolicy(subagents.spawn),
    providerRetry: transport.retry,
    providerStall: {
      firstEventMs: transport.streamFirstEventTimeoutSeconds * 1000,
      idleMs: transport.streamIdleTimeoutSeconds * 1000,
    },
    providerMaxInFlight: transport.maxInFlight,
    providerResponsesWebsockets: transport.openaiResponsesWebsockets,
    providerMuseCodeStore: transport.museCodeStoreResponses,
    providerMaxInFlightBy: transport.maxInFlightByProvider,
    plugins: {
      toolDeadlines: {
        toolMs: transport.toolTimeoutSeconds * 1000,
        userWaitMs: transport.consentWaitMinutes * 60_000,
        ...(transport.pluginDeadlineSeconds === 0
          ? {}
          : { maxMs: transport.pluginDeadlineSeconds * 1000 }),
      },
      idleStopMinutes: transport.idleStopMinutes,
    },
    mcpBudget: {
      connectMs: mcp.connectTimeoutSeconds * 1000,
      sessionMs: mcp.sessionMinutes * 60_000,
    },
    mcpClient: { ...mcp.client },
    liveTuning: liveTuningOf(runtime.access.tuning ?? {}),
    approvals: { unattendedMinutes: approvals.unattendedMinutes },
    offline: config.privacy.offline,
    addresses: {
      modelWrites: addresses.modelWrites === "allowed",
      replyPerMinute: addresses.replyPerMinute,
      settingsWrites: addresses.settingsWrites === "ask",
      settingApprovalSeconds: addresses.settingApprovalSeconds,
      settingMaxValueChars: addresses.settingMaxValueChars,
      privateSessions: config.privacy.private,
      sessionSearchSessions: addresses.sessionSearchSessions,
      sessionSearchRecords: addresses.sessionSearchRecords,
      sessionSearchBudget: addresses.sessionSearchBudget,
    },
    ask: {
      enabled: ask.enabled,
      timeoutSeconds: ask.timeoutSeconds,
      maxTimeoutSeconds: ask.maxTimeoutSeconds,
      unattendedMinutes: ask.unattendedMinutes,
    },
  };
}

interface PluginSources {
  readonly extensions: ExtensionsSource;
  readonly editor: ProfileEditorSource;
}
/** Every setting the agent can read about, and the way to hear that the list changed by itself. */
export interface CatalogSource {
  read(): readonly SettingCatalogEntry[];
  /** How many settings the last `read` left out (past the entry cap or the push budget). */
  dropped?(): number;
  subscribe(listener: () => void): () => void;
}

async function loadPluginCatalog(source: PluginSources): Promise<readonly SettingCatalogEntry[]> {
  const listing = await source.extensions.list();
  if (!listing.ok) return [];
  const eligible = listing.installed.filter(
    (item) => item.enabled && item.origin !== undefined && (item.settings?.length ?? 0) > 0,
  );
  if (eligible.length === 0) return [];
  const profiles = await source.editor.list();
  const profile = profiles.ok ? (profiles.active ?? profiles.profiles[0]?.id) : undefined;
  const saved = profile === undefined ? undefined : await source.editor.savedPackages(profile);
  if (saved?.ok !== true) return [];
  return pluginCatalog(
    eligible.map((item): PluginSettingsPackage => ({
      packageId: item.id,
      name: item.displayName ?? item.name,
      fields: item.settings ?? [],
      saved: savedOf(saved, item.origin as string, item.id),
    })),
  );
}

/**
 * The registry's settings, then the settings installed packages declare. Package settings come
 * from the runtime, so they are read when the packages change and join the next policy push.
 */
export function catalogSource(
  registry: SettingsRegistry,
  settings: Settings,
  packages?: PluginSources,
): CatalogSource & { refresh(): Promise<void> } {
  let plugins: readonly SettingCatalogEntry[] = [];
  const listeners = new Set<() => void>();
  const refresh = async (): Promise<void> => {
    if (packages === undefined) return;
    try {
      plugins = await loadPluginCatalog(packages);
    } catch {
      plugins = [];
    }
    for (const listener of listeners) listener();
  };
  // Installing a package, saving a profile and switching profile each change what it lists; a draft edit does not.
  const stops = [
    packages?.extensions.onChanged?.(() => void refresh()),
    packages?.editor.onChanged?.(() => void refresh()),
  ];
  let dropped = 0;
  return {
    refresh,
    read: () => {
      const entries = withinBudget(
        [...settingCatalog(registry, settings), ...plugins].slice(0, MAX_CATALOG_ENTRIES),
      );
      dropped = registry.definitions.length + plugins.length - entries.length;
      return entries;
    },
    dropped: () => dropped,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) for (const stop of stops) stop?.();
      };
    },
  };
}

/**
 * Tells the runtime the policy now and again whenever the settings change it. The settings catalog
 * goes whole once, then only the values that changed; the runtime says when it lacks the catalog a
 * delta is for (a new runtime after a workspace switch, a restart), and it is sent whole again. A
 * policy the runtime refuses is reported and sent again with the next change, since the runtime
 * still holds the old one. The first push waits for `begin` when given (the catalog is large to
 * build, and the first frame should not wait for it); `settled` covers that wait.
 */
export function followRuntimePolicy(
  session: {
    setPolicy(policy: RuntimePolicy): Promise<PolicyResult>;
    onAttach?(listener: () => void): () => void;
  },
  config: Store<SypiConfig>,
  client: ClientStore,
  catalog: CatalogSource,
  begin?: Promise<unknown>,
  approvals: helpers.HelperApprovals = helpers.helperApprovals,
): (() => void) & { settled(): Promise<void> } {
  const sentApprovals = helpers.approvalSync(approvals, 16);
  let sentBase = "";
  /** The catalog the runtime acknowledged: its revision and every value as sent. */
  let held: { revision: string; values: Map<string, string | null | undefined> } | undefined;
  /** Counts attached runtimes, so a reply from one that was left is not taken for the new one's. */
  let attached = 0;
  let sending = false;
  let waitingToBegin = true;
  let warnedDropped = 0; // told once per new count, once a session can show it
  let changedWhileSending = false;
  let waiters: (() => void)[] = [];
  /** Wakes whoever waits for the runtime to hold the latest policy. */
  const flush = (): void => {
    const woken = waiters;
    waiters = [];
    for (const wake of woken) wake();
  };
  const push = (): void => {
    // One policy at a time: a full catalog is large, and pushes sent back to back would pile up
    // past what the connection buffers and cost the runtime connection.
    if (sending) {
      changedWhileSending = true;
      return;
    }
    const entries = catalog.read();
    const dropped = catalog.dropped?.() ?? 0;
    if (dropped !== warnedDropped && client.get().activeSessionId !== undefined) {
      warnedDropped = dropped;
      const [was, it] = dropped === 1 ? ["setting was", "it"] : ["settings were", "them"];
      if (dropped > 0)
        postNotice(
          client,
          `${dropped} ${was} left out of the list the agent reads, so it cannot see or change ${it}.`,
        );
    }
    const revision = catalogRevision(entries);
    const base = runtimePolicy(config.get());
    const dirty = sentApprovals.pending();
    const baseKey = JSON.stringify(base);
    const whole = held?.revision !== revision;
    const changed: Record<string, string | null> = {};
    const sources: Record<string, SettingSource> = {};
    let count = 0;
    for (const entry of entries) {
      const value = valueOf(entry);
      if (!whole && value !== undefined && held?.values.get(entry.id) !== value) {
        changed[entry.id] = value;
        sources[entry.id] = entry.source ?? "default";
        count++;
      }
    }
    if (!whole && count === 0 && baseKey === sentBase && dirty.length === 0) return flush();
    sentBase = baseKey;
    sending = true;
    const runtime = attached;
    const policy: RuntimePolicy = {
      ...base,
      ...(dirty.length === 0
        ? {}
        : { helperModels: Object.fromEntries(dirty.map((item) => [item.id, item.refs])) }),
      addresses: {
        ...base.addresses,
        ...(whole
          ? { settingCatalog: { revision, entries: entries.map(toWire) } }
          : count > 0
            ? { settingValues: { revision, values: changed, sources } }
            : {}),
      },
    };
    void settle();
    async function settle(): Promise<void> {
      const result = await session.setPolicy(policy);
      if (runtime !== attached) {
        // Sent to the runtime that was left; the attach already asked for a full push.
      } else if (!result.ok) {
        if (sentBase === baseKey) sentBase = "";
        postNotice(
          client,
          `The runtime refused the settings it masks and resumes by: ${result.reason}`,
        );
      } else if ("catalogStale" in result) {
        held = undefined;
        changedWhileSending = true;
      } else {
        held = { revision, values: new Map(entries.map((entry) => [entry.id, valueOf(entry)])) };
        if (sentApprovals.commit(dirty)) changedWhileSending = true;
      }
      sending = false;
      if (!changedWhileSending) return flush();
      changedWhileSending = false;
      push();
    }
  };
  const start = (): void => {
    if (!waitingToBegin) return; // stopped while waiting
    waitingToBegin = false;
    push();
  };
  if (begin === undefined) start();
  else void begin.then(start, start);
  const stopValues = config.subscribe(push);
  const stopCatalog = catalog.subscribe(push);
  const stopApprovals = approvals.subscribe(push);
  const stopAttach = session.onAttach?.(() => {
    attached++;
    held = undefined;
    sentBase = "";
    sentApprovals.reset();
    changedWhileSending = true;
    push();
  });
  const stop = (): void => {
    stopValues();
    stopCatalog();
    stopApprovals();
    stopAttach?.();
    waitingToBegin = false;
    flush();
  };
  return Object.assign(stop, {
    settled: (): Promise<void> => {
      if (!sending && !waitingToBegin) return Promise.resolve();
      return new Promise<void>((resolve) => waiters.push(resolve));
    },
  });
}

/** The runtime took the policy; it answers `catalogStale` when it lacks the catalog a delta was for. */
export async function sendPolicy(
  request: (method: string, params: ControlObject) => Promise<unknown>,
  body: ControlObject,
  method = "client.runtime.policy.set",
): Promise<PolicyResult> {
  try {
    const reply = await request(method, body);
    return { ok: true, ...(record(reply)?.["catalogStale"] === true && { catalogStale: true }) };
  } catch (error) {
    return failure(error);
  }
}
