import { childDelegationPolicy } from "./child-delegation.ts";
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

const refs = (chain: readonly { credential: string; model: string }[]) =>
  chain.map((step) => ({ credentialReference: step.credential, modelReference: step.model }));

/** Role keys have no slash; `family/model` and `family/*` keys name the chosen model of a main-session turn. */
function fallbackChains(
  chains: Readonly<Record<string, readonly { credential: string; model: string }[]>>,
) {
  const entries = Object.entries(chains).map(([key, chain]) => [key, refs(chain)] as const);
  const roles = entries.filter(([key]) => !key.includes("/"));
  const models = entries.filter(([key]) => key.includes("/"));
  return {
    ...(roles.length === 0 ? {} : { roleChains: Object.fromEntries(roles) }),
    ...(models.length === 0 ? {} : { modelChains: Object.fromEntries(models) }),
  };
}

/** What the runtime is told of the user's settings: it masks, resumes, falls back and edits by them. */
export function runtimePolicy(config: SypiConfig): RuntimePolicy {
  const { subscription: pause, redaction, subagents, edits, ask, approvals, addresses } = config;
  const { transport, mcp } = config;
  const { modelRoles } = config;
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
    customProviders: transport.customProviders,
    modelFallback: {
      chain: config.models.fallbackChain.map((step) => ({
        credentialReference: step.credential,
        modelReference: step.model,
      })),
      ...fallbackChains(config.models.fallbackChains),
      ...(modelRoles.localRoles.length === 0
        ? {}
        : { localRoles: modelRoles.localRoles, localAllowRemote: modelRoles.allowRemoteLocal }),
      revert: config.models.fallbackRevert,
      on: config.models.fallbackOn,
      ...(config.models.accountRouting === "on"
        ? {
            quota: {
              reservePct: config.models.accountReservePct,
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
    providerMaxInFlightBy: transport.maxInFlightByProvider,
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
    mcpClient: { ...mcp.client },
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
    eligible.map(
      (item): PluginSettingsPackage => ({
        packageId: item.id,
        name: item.displayName ?? item.name,
        fields: item.settings ?? [],
        saved: savedOf(saved, item.origin as string, item.id),
      }),
    ),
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
  return {
    refresh,
    read: () =>
      withinBudget(
        [...settingCatalog(registry, settings), ...plugins].slice(0, MAX_CATALOG_ENTRIES),
      ),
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
 * still holds the old one.
 */
export function followRuntimePolicy(
  session: {
    setPolicy(policy: RuntimePolicy): Promise<PolicyResult>;
    onAttach?(listener: () => void): () => void;
  },
  config: Store<SypiConfig>,
  client: ClientStore,
  catalog: CatalogSource,
  approvals: helpers.HelperApprovals = helpers.helperApprovals,
): (() => void) & { settled(): Promise<void> } {
  const sentApprovals = helpers.approvalSync(approvals, 16);
  let sentBase = "";
  /** The catalog the runtime acknowledged: its revision and every value as sent. */
  let held: { revision: string; values: Map<string, string | null | undefined> } | undefined;
  /** Counts attached runtimes, so a reply from one that was left is not taken for the new one's. */
  let attached = 0;
  let sending = false;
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
  push();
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
    flush();
  };
  return Object.assign(stop, {
    settled: (): Promise<void> => {
      if (!sending) return Promise.resolve();
      return new Promise<void>((resolve) => waiters.push(resolve));
    },
  });
}

/** The runtime took the policy; it answers `catalogStale` when it lacks the catalog a delta was for. */
export async function sendPolicy(
  request: (method: string, params: ControlObject) => Promise<unknown>,
  body: ControlObject,
): Promise<PolicyResult> {
  try {
    const reply = await request("client.runtime.policy.set", body);
    return record(reply)?.["catalogStale"] === true
      ? { ok: true, catalogStale: true }
      : { ok: true };
  } catch (error) {
    return failure(error);
  }
}

/** Shows the runtime, then keeps the profile label in the store equal to the one the session reports. */
export function showRuntime<
  S extends { readonly runtime?: { readonly profile: string } | undefined },
>(
  client: { subscribe(listener: () => void): () => void },
  session: { readonly status: { readonly profile: string } },
  store: { set(update: (current: S) => S): void },
  runtime: NonNullable<S["runtime"]>,
): void {
  store.set((current) => ({ ...current, runtime }));
  client.subscribe(() => {
    const { profile } = session.status;
    store.set((current) =>
      current.runtime === undefined || current.runtime.profile === profile
        ? current
        : { ...current, runtime: { ...current.runtime, profile } },
    );
  });
}
