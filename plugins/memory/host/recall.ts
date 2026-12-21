import type { PluginHostJson, PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { MemoryRecord } from "../src/protocol.ts";
import type { MemorySnapshot } from "./state-model.ts";
import type { Effect, Publisher } from "./panel.ts";
import { Embedder } from "./embed.ts";
import { rank, type Semantic } from "./rank.ts";
import type { Settings } from "./settings.ts";

/** What recall, reflect and auto-recall need from the consumer: its state, settings and write path. */
export interface Port {
  readonly instance: PluginHostInstance;
  /** This workspace's project id, stamped on memories saved here. */
  readonly projectId: string;
  readonly publisher: Publisher;
  readonly effect: Effect;
  load(occurrenceId: string): Promise<MemorySnapshot>;
  settings(occurrenceId: string, scope: PluginHostScope): Promise<Settings>;
  write(
    occurrenceId: string,
    scope: PluginHostScope,
    input: { id: string; text: string; source: string },
    fits: Fits,
  ): Promise<Output>;
  remove(occurrenceId: string, scope: PluginHostScope, id: string, fits: Fits): Promise<Output>;
}
export type Output = { result: string };
export type Fits = (output: Output) => boolean;

const PINS = "pins";

/** The memories recall may show here: with `project` scope, other projects' memories are left out. */
export const inScope = (
  records: readonly MemoryRecord[],
  config: { readonly scope: "project" | "profile" },
  projectId: string,
): readonly MemoryRecord[] =>
  config.scope === "profile"
    ? records
    : records.filter(
        ({ writtenBy: { project } }) => project === undefined || project === projectId,
      );
const round = (value: number) => Math.round(value * 1000) / 1000;
export const refused = (reason: string): Output => ({
  result: JSON.stringify({ kind: "refused", reason }),
});

export class Recall {
  /**
   * The memories and pins this process last read or wrote. Request hooks hold no state authority,
   * so auto-recall ranks from this copy; every change to the store passes through this process.
   */
  snapshot: MemorySnapshot | undefined;
  pinned: ReadonlySet<string> = new Set();
  readonly embedder = new Embedder();
  constructor(private readonly port: Port) {}

  /** The similarities to blend into a ranking, or why recall falls back to keywords alone. */
  async blend(
    config: Settings,
    records: readonly MemoryRecord[],
    query: string,
    background: boolean,
  ): Promise<{ semantic?: Semantic; notice?: string }> {
    if (!config.semantic) return {};
    const found = await this.embedder.similarities(config, records, query, background);
    return "notice" in found
      ? { notice: found.notice }
      : {
          semantic: {
            similarity: found.similarity,
            weight: config.semanticWeight,
            minSimilarity: config.semanticMinSimilarity,
          },
        };
  }

  private async loadPins(occurrenceId: string) {
    const stored = (await this.port.effect(occurrenceId, { kind: "state.read", key: PINS })) as {
      revision: string | null;
      value?: unknown;
    };
    const ids =
      stored.revision !== null && Array.isArray(stored.value)
        ? stored.value.filter((item): item is string => typeof item === "string")
        : [];
    this.pinned = new Set(ids);
    return { revision: stored.revision, ids: new Set(ids) };
  }

  async pins(occurrenceId: string): Promise<Set<string>> {
    return (await this.loadPins(occurrenceId)).ids;
  }

  /** The read in flight, so a request hook that overtakes its observer waits for it. */
  priming: Promise<void> | undefined;

  /** Reads the store into the copy that auto-recall ranks from. */
  async prime(occurrenceId: string): Promise<void> {
    await this.port.load(occurrenceId);
    await this.loadPins(occurrenceId);
  }

  async pin(occurrenceId: string, input: { id: string; pinned: boolean }): Promise<Output> {
    const { records } = await this.port.load(occurrenceId);
    if (!records.some((record) => record.id === input.id)) return refused("No such memory to pin");
    const { revision, ids } = await this.loadPins(occurrenceId);
    if (input.pinned) ids.add(input.id);
    else ids.delete(input.id);
    await this.port.effect(occurrenceId, {
      kind: "state.compare-exchange",
      key: PINS,
      expectedRevision: revision,
      value: [...ids].toSorted() as PluginHostJson,
    });
    this.pinned = ids;
    return { result: JSON.stringify({ kind: "pinned", id: input.id, pinned: input.pinned }) };
  }

  async recall(
    occurrenceId: string,
    scope: PluginHostScope,
    input: { query: string; limit?: number },
    fits: Fits,
  ): Promise<Output> {
    const config = await this.port.settings(occurrenceId, scope);
    const records = inScope(
      (await this.port.load(occurrenceId)).records,
      config,
      this.port.projectId,
    );
    const { semantic, notice } = await this.blend(config, records, input.query, false);
    const ranked = rank(
      records,
      input.query,
      config,
      await this.pins(occurrenceId),
      Date.now(),
      0,
      semantic,
    );
    let shown = ranked.slice(0, input.limit ?? config.recallTopK);
    const body = () => ({
      result: JSON.stringify({
        kind: "recalled",
        considered: records.length,
        more: shown.length < ranked.length,
        ...(notice === undefined ? {} : { notice }),
        results: shown.map(
          ({ record, score, relevance, similarity, recency, pinned, matched }) => ({
            id: record.id,
            score: round(score),
            relevance: round(relevance),
            ...(similarity === undefined ? {} : { similarity: round(similarity) }),
            recency: round(recency),
            pinned,
            matched,
            text: record.text,
            source: { kind: record.source.kind, label: record.source.label },
            writtenAt: record.writtenBy.writtenAt ?? null,
            sessionId: record.writtenBy.sessionId ?? null,
          }),
        ),
      }),
    });
    while (!fits(body()) && shown.length > 1) shown = shown.slice(0, -1);
    return body();
  }
}
