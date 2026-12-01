import type {
  LifecycleEvent,
  SettingChange,
} from "../../../../../packages/protocol/src/event-contract.ts";
import type { Clock } from "./clock.ts";

type Ids = { clientId: string; submissionId: string; callId: string };

/** What a person answers a question with: the options ticked and their own words. */
export interface AskAnswerInput {
  readonly selected: readonly string[];
  readonly text: string;
}

export type AskOutcome = AskAnswerInput | null | "timed-out" | "cancelled";

/** The questions a fixture script asks: the same `ask.*` events the runtime sends. */
export class FixtureAsks {
  readonly #waiting = new Map<string, (answer: AskAnswerInput | null) => void>();
  readonly #clock: Clock;
  readonly #emit: (event: LifecycleEvent) => void;
  readonly #ids: (callId: string) => Ids;
  readonly #cancelled: Promise<never>;

  constructor(
    clock: Clock,
    emit: (event: LifecycleEvent) => void,
    ids: (callId: string) => Ids,
    cancelled: Promise<never>,
  ) {
    this.#clock = clock;
    this.#emit = emit;
    this.#ids = ids;
    this.#cancelled = cancelled;
  }

  /** Asks the person a question and waits for their answer (`null`: skipped); the run's stop cancels it. */
  async ask(
    askId: string,
    question: {
      readonly mode: "single" | "multiple" | "text";
      readonly question: string;
      readonly options?: readonly { readonly label: string; readonly description: string | null }[];
      readonly recommended?: readonly string[];
      readonly timeoutMs?: number;
      /** Set for a request the host itself puts to the person for a package. */
      readonly origin?: { readonly id: string; readonly origin: string };
      /** Set for a settings change the agent proposed. */
      readonly change?: SettingChange;
    },
  ): Promise<AskOutcome> {
    const ids = { ...this.#ids(`call-${askId}`), askId };
    const deadline =
      question.timeoutMs === undefined ? null : this.#clock.now() + question.timeoutMs;
    this.#emit({
      kind: "ask.requested",
      ...ids,
      mode: question.mode,
      question: question.question,
      options: question.options ?? [],
      recommended: question.recommended ?? [],
      deadline,
      ...(question.origin ? { origin: question.origin } : {}),
      ...(question.change ? { change: question.change } : {}),
    });
    let outcome: AskOutcome = "cancelled";
    try {
      outcome = await Promise.race([
        new Promise<AskAnswerInput | null>((resolve) => this.#waiting.set(askId, resolve)),
        this.#cancelled,
        ...(question.timeoutMs === undefined
          ? []
          : [this.#clock.sleep(question.timeoutMs).then(() => "timed-out" as const)]),
      ]);
      return outcome;
    } finally {
      this.#waiting.delete(askId);
      this.#emit({
        kind: "ask.resolved",
        ...ids,
        outcome: typeof outcome === "string" ? outcome : outcome === null ? "skipped" : "answered",
      });
    }
  }

  /** Answers `askId` only; false when it is not waiting. */
  resolve(askId: string, answer: AskAnswerInput | null): boolean {
    const waiting = this.#waiting.get(askId);
    waiting?.(answer);
    return waiting !== undefined;
  }
}
