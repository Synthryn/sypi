import type { ModelEntry, ModelsSource } from "../../runtime/models.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { matchRank } from "./model.ts";
import type { ComposerSources } from "./sources.ts";
import type { Candidate } from "./providers.ts";

/**
 * Models the person approved from the composer for helpers and sub-agents, per session and only
 * in memory. Approving never selects the model for the conversation: the runtime reads a
 * session's approvals only as extra entries of `subagents.allowedModels` for that session's own
 * new runs; work already admitted keeps what it was admitted with.
 */
export interface HelperApprovals {
  approve(sessionId: string, entry: ModelEntry): void;
  /** Takes the model back out; `sessions()` keeps naming the session so the runtime hears the empty list. */
  revoke(sessionId: string, key: string): void;
  approved(sessionId: string): readonly ModelEntry[];
  /** Every session this client approved a model in. */
  sessions(): readonly string[];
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
    revoke(sessionId, key) {
      if (bySession.get(sessionId)?.delete(key) !== true) return;
      for (const listener of listeners) listener();
    },
    approved: (sessionId) => [...(bySession.get(sessionId)?.values() ?? [])],
    sessions: () => [...bySession.keys()],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** What the runtime is told of one session's approvals: only the credential and model, never a key or name. */
export function approvedModelRefs(approved: readonly ModelEntry[]) {
  return approved.map((entry) => ({
    credentialReference: entry.credentialId,
    modelReference: entry.model,
  }));
}

/**
 * What the runtime holds of the approvals, per session (session id to the JSON sent). Only sessions
 * whose approvals changed are sent, at most `max` per policy, as the runtime refuses more.
 */
export function approvalSync(approvals: HelperApprovals, max: number) {
  const sent = new Map<string, string>();
  return {
    pending: () =>
      approvals
        .sessions()
        .map((id) => ({ id, refs: approvedModelRefs(approvals.approved(id)) }))
        .map((item) => ({ ...item, key: JSON.stringify(item.refs) }))
        .filter((item) => sent.get(item.id) !== item.key)
        .slice(0, max),
    /** Records what the runtime took; true when more sessions than `max` still wait. */
    commit(items: readonly { id: string; key: string }[]): boolean {
      for (const item of items) sent.set(item.id, item.key);
      return items.length === max;
    },
    reset: () => sent.clear(),
  };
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
    revoke: (sessionId, key) => approvals.revoke(sessionId, key),
  };
}

/** A picked `^` row toggles: approves the model for the session, or revokes it when already approved. */
export async function toggleHelperModel(
  helper: ComposerSources["helperModels"],
  sessionId: string,
  pick: { readonly key: string; readonly label: string },
): Promise<string | undefined> {
  if (helper === undefined) return undefined;
  if (helper.approvedKeys(sessionId).includes(pick.key)) {
    helper.revoke(sessionId, pick.key);
    return `${pick.label} no longer approved for helpers`;
  }
  return (await helper.approve(sessionId, pick.key))
    ? `${pick.label} approved for helpers, this session only`
    : undefined;
}
