import type { PruneReport } from "../../../../../packages/runtime/src/context/prune.ts";
import type { PruneAsk } from "../../runtime/context-control.ts";
import type { ContextViewConfig } from "../../config/domains/context-view.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

/** The most results one `ids` request may name. */
const MAX_IDS = 128;

/** Drops a preview's results by id, at most `MAX_IDS` per request, as one combined report. */
async function inChunks(
  prune: NonNullable<RuntimeControl["pruneContext"]>,
  effectIds: readonly string[],
  dryRun: boolean,
): Promise<PruneReport | undefined> {
  let combined: PruneReport | undefined;
  for (let at = 0; at < effectIds.length; at += MAX_IDS) {
    const next = await prune({ mode: "ids", effectIds: effectIds.slice(at, at + MAX_IDS) }, dryRun);
    if (next.mode === "restore") continue;
    combined =
      combined === undefined
        ? next
        : {
            ...combined,
            dropped: [...combined.dropped, ...next.dropped],
            skipped: [...combined.skipped, ...next.skipped],
            bytesAfter: next.bytesAfter,
            tokensSaved: combined.tokensSaved + next.tokensSaved,
            observed: combined.observed || next.observed,
          };
  }
  return combined;
}

export interface PruneState {
  /** The last preview or applied report. */
  readonly report: PruneReport | undefined;
  /**
   * The tool results the preview would drop, which Apply drops by id: the context can change between
   * preview and Apply, and a recomputed keep-last would drop results the preview never listed.
   */
  readonly pending: readonly string[] | undefined;
  /** Tool results ticked in the report for Preview selected. */
  readonly selected: readonly string[];
  readonly notice: string | undefined;
  readonly error: string | undefined;
}

const START: PruneState = {
  report: undefined,
  pending: undefined,
  selected: [],
  notice: undefined,
  error: undefined,
};

export interface Pruner {
  readonly state: Store<PruneState>;
  reset(): void;
  /** Preview leaving out all but the newest `pruneKeepLast` tool results. */
  planKeepLast(): Promise<void>;
  planSelected(): Promise<void>;
  toggle(effectId: string): void;
  apply(): Promise<void>;
  restore(): Promise<void>;
}

export function createPruner(deps: {
  readonly control: () => RuntimeControl;
  readonly config: () => ContextViewConfig;
  readonly running: () => boolean;
  /** Re-read what the viewer shows after the runtime changed. */
  readonly refresh: () => Promise<void>;
}): Pruner {
  const state = createStore<PruneState>(START);
  const patch = (next: Partial<PruneState>): void => state.set((s) => ({ ...s, ...next }));

  async function run(request: PruneAsk, dryRun: boolean): Promise<void> {
    const words = deps.config();
    const prune = deps.control().pruneContext;
    if (prune === undefined) return;
    if (deps.running()) {
      patch({ error: words.runningNote, notice: undefined });
      return;
    }
    try {
      const outcome =
        request.mode === "ids" && request.effectIds.length > MAX_IDS
          ? await inChunks(prune, request.effectIds, dryRun)
          : await prune(request, dryRun);
      if (outcome === undefined) return;
      if (outcome.mode === "restore") {
        patch({
          report: undefined,
          pending: undefined,
          selected: [],
          notice: fill(words.pruneRestored, { count: outcome.restored.length }),
          error: undefined,
        });
      } else {
        patch({
          report: outcome,
          pending:
            dryRun && outcome.dropped.length > 0
              ? outcome.dropped.map((item) => item.effectId)
              : undefined,
          selected: dryRun ? state.get().selected : [],
          notice: outcome.observed ? undefined : words.pruneNothing,
          error: undefined,
        });
      }
    } catch (error) {
      patch({
        error: fill(words.pruneFailed, {
          reason: error instanceof Error ? error.message : String(error),
        }),
        notice: undefined,
      });
      return;
    }
    if (!dryRun) await deps.refresh();
  }

  return {
    state,
    reset: () => state.set(START),
    planKeepLast: () => run({ mode: "keep-last", count: deps.config().pruneKeepLast }, true),
    planSelected() {
      const { selected } = state.get();
      return selected.length === 0
        ? Promise.resolve()
        : run({ mode: "ids", effectIds: selected }, true);
    },
    toggle: (effectId) =>
      state.set((s) => ({
        ...s,
        selected: s.selected.includes(effectId)
          ? s.selected.filter((id) => id !== effectId)
          : [...s.selected, effectId].slice(0, MAX_IDS),
      })),
    async apply() {
      const { pending } = state.get();
      if (pending !== undefined) await run({ mode: "ids", effectIds: pending }, false);
    },
    restore: () => run({ mode: "restore" }, false),
  };
}
