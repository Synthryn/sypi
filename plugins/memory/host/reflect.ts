import type {
  ChildRoleBinding,
  ChildWorkSnapshot,
  PluginHostJson,
  PluginHostScope,
} from "sypi/sdk/host";
import { rank } from "./rank.ts";
import { refused, type Fits, type Output, type Port, type Recall } from "./recall.ts";

const KEY = "reflect-proposal";
const MAX_SUMMARY = 2000;
const MAX_TASK = 15_500;
const PROMPT =
  "Consolidate the saved notes below into one short memory. Keep every durable fact, preference " +
  "and decision; merge duplicates; drop what the notes contradict or supersede in favour of the " +
  "newer note. Answer with only the memory text: plain prose or a short list, under 1500 " +
  "characters, no preface, no ids.";
/** True for the text of a reflection request: the model's exchange about the notes is not the user's turn. */
export const isReflectionRequest = (text: string): boolean => text.includes(PROMPT);
const SETUP =
  'No reflection model is configured. Bind the "reflect" role of the memory package to a model ' +
  "under Plugins → Child work in the profile editor (enabling the package binds it to the " +
  "profile's own model when the profile has none).";

export interface Proposal {
  id: string;
  text: string;
  sources: string[];
  topic: string;
  createdAt: number;
}
/** How the reflection model is asked: a user command may delegate; a model tool starts a child. */
export type Ask = (task: string, config: { reflectRole: string }) => Promise<string>;

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
const clip = (text: string, limit: number) => (text.length > limit ? text.slice(0, limit) : text);

export class Reflection {
  constructor(
    private readonly port: Port,
    private readonly recall: Recall,
  ) {}

  /** Asks through a child started by the model's tool call (consent for the tool covers it). */
  asChild(occurrenceId: string, scope: PluginHostScope, remainingMs: number): Ask {
    return async (task, config) => {
      const effect = (spec: Parameters<Port["effect"]>[1]) =>
        this.port.effect(occurrenceId, spec, Math.min(115_000, remainingMs));
      const offered = (await effect({
        kind: "child.roles",
        parentRunId: scope.runId,
      })) as unknown as { contextRevision: string; roles: ChildRoleBinding[] };
      const role = offered.roles.find((candidate) => candidate.roleId === config.reflectRole);
      if (!role) throw new Error("no role");
      const started = (await effect({
        kind: "child.start",
        parentRunId: scope.runId,
        expectedContextRevision: offered.contextRevision,
        delegationKey: occurrenceId,
        roleId: role.roleId,
        expectedRoleBindingRevision: role.revision,
        task,
        context: [],
      })) as unknown as ChildWorkSnapshot;
      const done = (await effect({
        kind: "child.await",
        parentRunId: scope.runId,
        childRunId: started.child.execution.runId,
      })) as unknown as ChildWorkSnapshot;
      return done.result?.text ?? "";
    };
  }

  /** Asks through the host's command delegation, which also records the answer in the transcript. */
  asDelegate(occurrenceId: string, scope: PluginHostScope, remainingMs: number): Ask {
    return async (task, config) => {
      const done = (await this.port.effect(
        occurrenceId,
        { kind: "child.delegate", parentRunId: scope.runId, roleId: config.reflectRole, task },
        Math.min(115_000, remainingMs),
      )) as { text?: unknown } | null;
      return typeof done?.text === "string" ? done.text : "";
    };
  }

  /** Gathers the memories related to `topic` (or to the newest memory), asks, stores the proposal. */
  async propose(
    occurrenceId: string,
    scope: PluginHostScope,
    topic: string,
    ask: Ask,
  ): Promise<Output> {
    const config = await this.port.settings(occurrenceId, scope);
    const { records } = await this.port.load(occurrenceId);
    const newest = records
      .toSorted((a, b) => (b.writtenBy.writtenAt ?? 0) - (a.writtenBy.writtenAt ?? 0))
      .at(0);
    const seed = topic.trim() || newest?.text || "";
    const related = rank(
      records,
      seed,
      config,
      await this.recall.pins(occurrenceId),
      Date.now(),
    ).slice(0, config.reflectMaxMemories);
    if (related.length < 2) return refused("Fewer than two related memories to consolidate");
    const notes = related.map(({ record }) => `[${record.id}] ${clip(record.text, 1500)}`);
    const task = clip(`${PROMPT}\n\n## Notes\n${notes.join("\n\n")}`, MAX_TASK);
    let answer: string;
    try {
      answer = await ask(task, config);
    } catch {
      return refused(SETUP);
    }
    const text = clip(answer.trim(), MAX_SUMMARY);
    if (!text) return refused(`The reflection model gave no summary. ${SETUP}`);
    const sources = related.map(({ record }) => record.id);
    const proposal: Proposal = {
      id: `summary-${slug(topic || sources[0] || "notes")}-${Date.now().toString(36)}`,
      text,
      sources,
      topic,
      createdAt: Date.now(),
    };
    await this.store(occurrenceId, { proposal });
    await this.show(occurrenceId, scope, proposal).catch(() => undefined);
    return {
      result: JSON.stringify({
        kind: "proposed",
        id: proposal.id,
        text,
        sources,
        saved: false,
        next: "Ask the user to approve with /memory-reflect-apply or discard with /memory-reflect-discard; nothing is saved until they do.",
      }),
    };
  }

  /** The user's approval: saves the pending summary as a memory (sources stay) and clears it. */
  async apply(occurrenceId: string, scope: PluginHostScope, fits: Fits): Promise<Output> {
    const { proposal } = await this.load(occurrenceId);
    if (!proposal) return refused("No proposed summary to approve");
    const written = await this.port.write(
      occurrenceId,
      scope,
      {
        id: proposal.id,
        text: proposal.text,
        source: clip(`Consolidated from ${proposal.sources.join(", ")}`, 1024),
      },
      fits,
    );
    if ((JSON.parse(written.result) as { kind?: string }).kind !== "written") return written;
    await this.store(occurrenceId, { proposal: null });
    return {
      result: JSON.stringify({ kind: "applied", id: proposal.id, sources: proposal.sources }),
    };
  }

  async discard(occurrenceId: string): Promise<Output> {
    const { proposal } = await this.load(occurrenceId);
    if (proposal) await this.store(occurrenceId, { proposal: null });
    return { result: JSON.stringify({ kind: "discarded", existed: proposal !== null }) };
  }

  /** The summary waiting for approval, for the list panel. */
  async pending(occurrenceId: string): Promise<Proposal | null> {
    return (await this.load(occurrenceId)).proposal;
  }

  private async load(occurrenceId: string): Promise<{ proposal: Proposal | null }> {
    const stored = (await this.port.effect(occurrenceId, { kind: "state.read", key: KEY })) as {
      revision: string | null;
      value?: { proposal?: Proposal | null };
    };
    return { proposal: stored.revision === null ? null : (stored.value?.proposal ?? null) };
  }

  private async store(occurrenceId: string, value: { proposal: Proposal | null }) {
    const stored = (await this.port.effect(occurrenceId, { kind: "state.read", key: KEY })) as {
      revision: string | null;
    };
    await this.port.effect(occurrenceId, {
      kind: "state.compare-exchange",
      key: KEY,
      expectedRevision: stored.revision,
      value: value as unknown as PluginHostJson,
    });
  }

  private show(occurrenceId: string, scope: PluginHostScope, proposal: Proposal) {
    return this.port.publisher.show(occurrenceId, scope, "Proposed memory", [
      "◌ Proposed summary (not saved)",
      proposal.text,
      `From: ${proposal.sources.join(", ")}`,
      "Approve with /memory-reflect-apply, or discard with /memory-reflect-discard.",
    ]);
  }
}
