import { toHostJson, type PluginHostScope } from "@synthryn/sypi/sdk/host";
import { refused, type Fits, type Output, type Port } from "./recall.ts";

const KEY = "review";
/** Facts waiting for the user; past this the oldest is dropped. */
const REVIEW_MAX = 32;

export interface Mined {
  id: string;
  text: string;
  source: string;
}

/** A fact as the list says it. */
const words = ({ id, text }: Mined): string => `[${id}] ${text}`;

/**
 * The review list: facts the package mined by itself wait here until the user accepts them with
 * `/memory-accept`, or turns them down with `/memory-reject`. Nothing waiting is recalled.
 */
export class Review {
  /** The facts each session was last shown, by id and words: only these can be accepted there. */
  private readonly shown = new Map<string, ReadonlySet<string>>();
  constructor(private readonly port: Port) {}

  async add(occurrenceId: string, fact: Mined): Promise<void> {
    const { revision, items } = await this.load(occurrenceId);
    const next = [...items.filter(({ id }) => id !== fact.id), fact].slice(-REVIEW_MAX);
    await this.store(occurrenceId, revision, next);
  }

  async list(occurrenceId: string, scope: PluginHostScope): Promise<Output> {
    const { items } = await this.load(occurrenceId);
    await this.port.publisher.show(
      occurrenceId,
      scope,
      "Mined memories to review",
      // One text for all of them: a panel's list holds 32 lines at most, this one's heading included.
      items.length
        ? [
            `${items.length} found automatically, not saved yet. Accept with /memory-accept <id|all>, or turn down with /memory-reject <id|all>.`,
            items.map(words).join("\n"),
          ]
        : ["Nothing is waiting for review."],
    );
    this.shown.set(scope.sessionId, new Set(items.map(words)));
    return { result: JSON.stringify({ kind: "reviewing", waiting: items.map(({ id }) => id) }) };
  }

  /**
   * Saves the named fact (or every waiting one for `all`) as memories and removes it from the list.
   * One this session was not shown as it is now saves nothing: the list is shown instead.
   */
  async accept(
    occurrenceId: string,
    scope: PluginHostScope,
    target: string,
    fits: Fits,
  ): Promise<Output> {
    const picked = await this.pick(occurrenceId, target);
    if ("result" in picked) return picked;
    const shown = this.shown.get(scope.sessionId);
    if (!picked.chosen.every((fact) => shown?.has(words(fact)))) {
      await this.list(occurrenceId, scope);
      return refused(
        `Nothing saved: read what waits in the panel, then run /memory-accept ${target} again`,
      );
    }
    const accepted: string[] = [];
    for (const fact of picked.chosen) {
      const written = await this.port.write(occurrenceId, scope, fact, fits);
      if ((JSON.parse(written.result) as { kind?: string }).kind !== "written") break;
      accepted.push(fact.id);
      await this.drop(occurrenceId, fact.id);
    }
    return { result: JSON.stringify({ kind: "accepted", ids: accepted }) };
  }

  async reject(occurrenceId: string, target: string): Promise<Output> {
    const picked = await this.pick(occurrenceId, target);
    if ("result" in picked) return picked;
    for (const { id } of picked.chosen) await this.drop(occurrenceId, id);
    return { result: JSON.stringify({ kind: "rejected", ids: picked.chosen.map(({ id }) => id) }) };
  }

  private async pick(occurrenceId: string, target: string) {
    const { items } = await this.load(occurrenceId);
    if (target === "") return refused("Name a waiting memory id, or all");
    const chosen = target === "all" ? items : items.filter(({ id }) => id === target);
    return chosen.length ? { chosen } : refused(`Nothing waiting for review matches: ${target}`);
  }

  private async drop(occurrenceId: string, id: string) {
    const { revision, items } = await this.load(occurrenceId);
    await this.store(
      occurrenceId,
      revision,
      items.filter((item) => item.id !== id),
    );
  }

  private async load(occurrenceId: string): Promise<{ revision: string | null; items: Mined[] }> {
    const stored = (await this.port.effect(occurrenceId, { kind: "state.read", key: KEY })) as {
      revision: string | null;
      value?: unknown;
    };
    return {
      revision: stored.revision,
      items:
        stored.revision !== null && Array.isArray(stored.value) ? (stored.value as Mined[]) : [],
    };
  }

  private async store(occurrenceId: string, revision: string | null, items: Mined[]) {
    await this.port.effect(occurrenceId, {
      kind: "state.compare-exchange",
      key: KEY,
      expectedRevision: revision,
      value: toHostJson(items),
    });
  }
}
