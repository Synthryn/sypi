import type { ChildDelegationPolicy } from "../../runtime/child-delegation.ts";
import type { ModelEntry, ModelsSource } from "../../runtime/models.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { matchRank } from "./model.ts";
import type { ComposerSources } from "./sources.ts";
import type { Candidate } from "./providers.ts";

/**
 * Models the person approved from the composer for helpers and sub-agents, per session and only
 * in memory. Approving never selects the model for the conversation: the runtime reads these only
 * as extra entries of `subagents.allowedModels`.
 */
export type Approved = readonly ModelEntry[];

export interface HelperApprovals {
  approve(sessionId: string, entry: ModelEntry): void;
  approved(sessionId: string): readonly ModelEntry[];
  subscribe(listener: () => void): () => void;
}

export function createHelperApprovals(): HelperApprovals {
  const bySession = new Map<string, Map<string, ModelEntry>>();
  const listeners = new Set<() => void>();
  return {
    approve(sessionId, entry) {
      const held = bySession.get(sessionId) ?? new Map<string, ModelEntry>();
      if (held.has(entry.key)) return;
      held.set(entry.key, entry);
      bySession.set(sessionId, held);
      for (const listener of listeners) listener();
    },
    approved: (sessionId) => [...(bySession.get(sessionId)?.values() ?? [])],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The user's delegation policy plus this session's approved models; nothing else in it changes. */
export function withHelperApprovals(
  policy: ChildDelegationPolicy,
  approved: readonly ModelEntry[],
): ChildDelegationPolicy {
  const extra = approved
    .filter(
      (entry) =>
        !policy.allowedModels.some(
          (item) =>
            item.credentialReference === entry.credentialId && item.modelReference === entry.model,
        ),
    )
    .map((entry) => ({
      credentialReference: entry.credentialId,
      modelReference: entry.model,
      efforts: [] as readonly string[],
    }));
  return extra.length === 0
    ? policy
    : { ...policy, allowedModels: [...policy.allowedModels, ...extra] };
}

/** The `^` popover rows: models matching what was typed, those already approved marked. */
export function modelCandidates(
  models: readonly ModelEntry[],
  approved: ReadonlySet<string>,
  query: string,
  config: SypiConfig["composer"],
): Candidate[] {
  const needle = query.toLowerCase();
  const prefix = config.modelPrefix;
  const ranked: { entry: ModelEntry; rank: number }[] = [];
  for (const entry of models) {
    const rank = Math.min(
      matchRank(entry.model, needle, config.completionMatch) ?? Infinity,
      matchRank(entry.name, needle, config.completionMatch) ?? Infinity,
    );
    if (rank !== Infinity) ranked.push({ entry, rank });
  }
  return ranked
    .toSorted((a, b) => a.rank - b.rank || a.entry.model.localeCompare(b.entry.model))
    .slice(0, config.argMaxResults)
    .map(({ entry }) => ({
      key: entry.key,
      label: `${prefix}${entry.model}`,
      aliases: [],
      detail: `${entry.providerLabel}${approved.has(entry.key) ? " (approved)" : ""}`,
      replacement: `${prefix}${entry.model} `,
      exact: entry.model === query,
      folder: false,
      icon: "",
    }));
}

/** Calls `push` when approvals change or another session is shown: approvals belong to one session. */
export function followApprovals(
  approvals: HelperApprovals,
  client: ClientStore,
  push: () => void,
): () => void {
  let shown = client.get().activeSessionId;
  const stopApprovals = approvals.subscribe(push);
  const stopClient = client.subscribe(() => {
    const now = client.get().activeSessionId;
    if (now === shown) return;
    shown = now;
    push();
  });
  return () => {
    stopApprovals();
    stopClient();
  };
}

/** The approvals of this client: the composer writes them, the runtime policy reads them. */
export const helperApprovals = createHelperApprovals();

/** The composer's view of the models and approvals. */
export function helperModelSource(
  models: Pick<ModelsSource, "models">,
  approvals: HelperApprovals = helperApprovals,
): NonNullable<ComposerSources["helperModels"]> {
  const list = async (): Promise<readonly ModelEntry[]> => {
    const listing = await models.models();
    return listing.ok ? listing.models : [];
  };
  return {
    list,
    approvedKeys: (sessionId) => approvals.approved(sessionId).map((entry) => entry.key),
    async approve(sessionId, key) {
      const entry = (await list()).find((item) => item.key === key);
      if (entry === undefined) return false;
      approvals.approve(sessionId, entry);
      return true;
    },
  };
}
