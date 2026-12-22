import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { unifiedDiff, type ActionCard } from "../acp/mirror.ts";
import type { OriginalStore } from "../artifacts/originals.ts";
import type { Journal, JournalEffect, JournalScope } from "../storage/journal.ts";
import { BatchActivity, runToolsFor } from "./run-tools.ts";

/** A card's text is capped before it is kept, well inside what one original may hold. */
const MAX_KEPT_CHARS = 64 * 1024;

const OUTCOME = { completed: "completed", failed: "failed", stopped: "cancelled" } as const;
const ACTIVITY_RESULT = {
  running: { status: "denied", reason: "stopped" },
  completed: { status: "completed" },
  failed: { status: "failed" },
  stopped: { status: "denied", reason: "stopped" },
} as const;

interface Recorded {
  readonly effectId: string;
  readonly effect: JournalEffect | undefined;
  readonly operation: ControlObject;
}

/**
 * Journals what the agent did by itself as ordinary tool effects: one intent when the action
 * starts, and one result when the message ends, so a diff that only arrives late still lands on its card.
 */
export class CardJournal {
  readonly #journal: Journal;
  readonly #scope: JournalScope;
  readonly #runId: string;
  readonly #originals: OriginalStore | undefined;
  readonly #label: string;
  readonly #activity: BatchActivity | undefined;
  readonly #mask: (text: string) => string;
  readonly #recorded = new Map<string, Recorded>();
  /** Cards whose live activity already ended: ending one twice would announce it twice. */
  readonly #ended = new Set<string>();
  #lost = false;

  constructor(input: {
    readonly journal: Journal;
    readonly scope: JournalScope;
    readonly runId: string;
    readonly originals: OriginalStore | undefined;
    readonly label: string;
  }) {
    this.#journal = input.journal;
    this.#scope = input.scope;
    this.#runId = input.runId;
    this.#originals = input.originals;
    this.#label = input.label;
    const tools = runToolsFor(input.journal);
    const sink = tools?.sinkFor(input.scope);
    this.#activity = tools && sink ? new BatchActivity(tools, input.scope, sink) : undefined;
    this.#mask = (text) => tools?.redactor.text("transcript", text) ?? text;
  }

  /** Whether any effect could not be recorded: the turn then needs reconciling, not completing. */
  get lost(): boolean {
    return this.#lost;
  }

  async begin(card: ActionCard): Promise<void> {
    if (this.#recorded.has(card.id)) return;
    const effectId = `acp-card-${this.#recorded.size + 1}`;
    const operation: ControlObject = {
      kind: "provider-action",
      tool: card.tool,
      target: this.#mask(card.target).slice(0, 1024),
      title: this.#mask(card.title).slice(0, 200),
      executedBy: this.#label,
    };
    try {
      const receipt = await this.#journal.recordIntent(this.#scope, effectId, operation);
      if (!receipt.created) throw new Error("effect already recorded");
      this.#recorded.set(card.id, { effectId, effect: receipt.effect, operation });
    } catch {
      this.#lost = true;
      return;
    }
    this.#activity?.intent(
      effectId,
      {
        kind: card.tool,
        ...(card.tool === "command" || card.target === "" ? {} : { path: card.target }),
        ...(card.diff === undefined ? {} : { replacement: card.diff.newText }),
      },
      card.title,
    );
    this.#activity?.start(effectId, null, this.#runId);
  }

  /** The live card ends now (its status is known); the journal result waits for the message end. */
  finished(card: ActionCard): void {
    const recorded = this.#recorded.get(card.id);
    if (recorded === undefined || this.#ended.has(card.id)) return;
    this.#ended.add(card.id);
    this.#activity?.finish(recorded.effectId, ACTIVITY_RESULT[card.status]);
  }

  async settle(card: ActionCard): Promise<void> {
    const recorded = this.#recorded.get(card.id);
    if (recorded === undefined) return;
    const status = card.status === "running" ? "stopped" : card.status;
    this.finished({ ...card, status });
    try {
      if (this.#originals && recorded.effect) {
        const diff = card.diff === undefined ? undefined : unifiedDiff(card.diff);
        await this.#originals.capture(recorded.effect, {
          operation: recorded.operation,
          result: {
            status: OUTCOME[status],
            operation: "provider-action",
            ...(diff === undefined
              ? {}
              : {
                  diff: this.#mask(diff.text).slice(0, MAX_KEPT_CHARS),
                  added: diff.added,
                  removed: diff.removed,
                }),
            ...(card.output === undefined
              ? {}
              : { output: this.#mask(card.output).slice(0, MAX_KEPT_CHARS) }),
            ...(card.exitCode === undefined ? {} : { exitCode: card.exitCode }),
          },
        });
      }
    } catch {
      // The card's detail is a convenience; the outcome below is what the journal needs.
    }
    try {
      const receipt = await this.#journal.recordResult(
        this.#scope,
        recorded.effectId,
        OUTCOME[status],
      );
      if (!receipt.created) this.#lost = true;
    } catch {
      this.#lost = true;
    }
  }

  close(): void {
    this.#activity?.close();
  }
}
