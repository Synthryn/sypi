import { createHash } from "node:crypto";
import { toHostJson, type PluginHostScope } from "@synthryn/sypi/sdk/host";
import { textNode } from "./panel.ts";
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
const SAVE = "save:";
const LATER = "later";
const digest = (items: readonly Mined[]): string =>
  createHash("sha256")
    .update(JSON.stringify(items.map(words)))
    .digest("hex");

/**
 * The review list: facts the package mined by itself wait here until the user saves them with the
 * button under the list (or one with `/memory-accept`), or turns them down with `/memory-reject`.
 * Nothing waiting is recalled.
 */
export class Review {
  /** The facts each session was last shown, by id and words: only these can be accepted by id there. */
  private readonly shown = new Map<string, ReadonlySet<string>>();
  constructor(private readonly port: Port) {}

  async add(occurrenceId: string, fact: Mined): Promise<void> {
    const { revision, items } = await this.load(occurrenceId);
    const next = [...items.filter(({ id }) => id !== fact.id), fact].slice(-REVIEW_MAX);
    await this.store(occurrenceId, revision, next);
  }

  /** Shows all that waits, with the button that saves exactly what the list says. */
  async list(occurrenceId: string, scope: PluginHostScope, notice?: string): Promise<Output> {
    const { items } = await this.load(occurrenceId);
    const { publisher } = this.port;
    const said =
      items.length === 0
        ? "Nothing is waiting for review."
        : `${items.length} found automatically, not saved yet. Once saved, later sessions recall them. Save one alone with /memory-accept <id>; turn down with /memory-reject <id|all>.`;
    await publisher.publish(
      occurrenceId,
      scope,
      publisher.spec(
        scope,
        "Mined memories to review",
        [
          ...(notice === undefined ? [] : [textNode("notice", notice)]),
          textNode("status", said),
          ...(items.length === 0
            ? []
            : [
                // One text for all of them: a panel's list holds 32 lines at most.
                textNode("waiting", items.map(words).join("\n")),
                {
                  kind: "button" as const,
                  nodeId: `${SAVE}${digest(items)}`,
                  label: items.length === 1 ? "Save it" : `Save all ${items.length}`,
                  approves: true as const,
                },
                { kind: "button" as const, nodeId: LATER, label: "Not now" },
              ]),
        ],
        notice ?? said,
      ),
    );
    this.shown.set(scope.sessionId, new Set(items.map(words)));
    return { result: JSON.stringify({ kind: "reviewing", waiting: items.map(({ id }) => id) }) };
  }

  /** A button of the list. Saving is refused, and the list shown again, when it is no longer what was shown. */
  async press(
    occurrenceId: string,
    scope: PluginHostScope,
    nodeId: string,
    fits: Fits,
  ): Promise<Output> {
    const { items } = await this.load(occurrenceId);
    if (nodeId === LATER) {
      await this.port.publisher.show(occurrenceId, scope, "Mined memories to review", [
        `${items.length} still waiting, not saved. /memory-review shows them.`,
      ]);
      return { result: JSON.stringify({ kind: "waiting" }) };
    }
    if (!nodeId.startsWith(SAVE)) throw new Error("Unknown memory button");
    if (nodeId !== `${SAVE}${digest(items)}`) {
      const reason = "Nothing saved: the list changed since it was shown. This is what waits now.";
      await this.list(occurrenceId, scope, reason);
      return refused(reason);
    }
    const { accepted, problem } = await this.save(occurrenceId, scope, items, fits);
    await this.list(
      occurrenceId,
      scope,
      `Saved ${accepted.length} of ${items.length}.${problem === undefined ? "" : ` ${problem}`}`,
    );
    return { result: JSON.stringify({ kind: "accepted", ids: accepted }) };
  }

  /**
   * Saves the named fact, if this session was shown it as it is now. Otherwise, and for `all`, it saves
   * nothing and brings up the list, whose button saves all of it.
   */
  async accept(
    occurrenceId: string,
    scope: PluginHostScope,
    target: string,
    fits: Fits,
  ): Promise<Output> {
    if (target === "all") return this.list(occurrenceId, scope);
    const picked = await this.pick(occurrenceId, target);
    if ("result" in picked) return picked;
    const shown = this.shown.get(scope.sessionId);
    if (!picked.chosen.every((fact) => shown?.has(words(fact)))) {
      await this.list(occurrenceId, scope);
      return refused("Nothing saved: read what waits in the panel first, and save it there");
    }
    const { accepted } = await this.save(occurrenceId, scope, picked.chosen, fits);
    return { result: JSON.stringify({ kind: "accepted", ids: accepted }) };
  }

  /** Writes the facts as memories and takes them off the list, up to the first the store refuses. */
  private async save(
    occurrenceId: string,
    scope: PluginHostScope,
    facts: readonly Mined[],
    fits: Fits,
  ): Promise<{ accepted: string[]; problem?: string | undefined }> {
    const accepted: string[] = [];
    for (const fact of facts) {
      const written = await this.port.write(occurrenceId, scope, fact, fits);
      const { kind, reason } = JSON.parse(written.result) as { kind?: string; reason?: string };
      if (kind !== "written") return { accepted, problem: reason };
      accepted.push(fact.id);
      await this.drop(occurrenceId, fact.id);
    }
    return { accepted };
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
