import { randomUUID } from "node:crypto";
import {
  ASK_MODES,
  MAX_ACTIVITY_TEXT,
  type ActivityEvent,
  type AskMode,
  type AskOption,
  type SettingChange,
  type AskOutcome,
  type EventHistoryIdentity,
} from "../../../protocol/src/event-contract.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type { OriginalStore } from "../artifacts/originals.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";
import { todoSessionKey } from "./todo.ts";

export { ASK_MODES };

const MAX_OPTIONS = 16;
const MAX_ANSWER_TEXT = 4096;
const MAX_TIMEOUT_SECONDS = 3600;

/** Model-facing arguments of the `ask` tool, normalised: strict schemas send every key, unused ones null. */
export interface AskArguments {
  readonly question: string;
  readonly mode: AskMode;
  /** Empty for a free-text question. */
  readonly options: readonly AskOption[];
  /** Labels of recommended options (at most one for a single choice); answered when the time runs out. */
  readonly recommended: readonly string[];
  /** Seconds before the question answers itself; null uses the user's default. */
  readonly timeoutSeconds: number | null;
}

/** Text of a question as a card shows it: whole, or undefined when it is longer than a client takes. */
const askable = (value: string): string | undefined => {
  const text = value.trim();
  return text.length <= MAX_ACTIVITY_TEXT ? text : undefined;
};

/** Checks untrusted model arguments; undefined when they cannot be asked. */
export function parseAskArguments(
  value: Readonly<Record<string, unknown>>,
): AskArguments | undefined {
  const mode = value["mode"];
  if (typeof mode !== "string" || !ASK_MODES.some((known) => known === mode)) return undefined;
  const question = typeof value["question"] === "string" ? askable(value["question"]) : undefined;
  if (!question) return undefined;
  const rawOptions = value["options"] ?? [];
  if (!Array.isArray(rawOptions) || rawOptions.length > MAX_OPTIONS) return undefined;
  const options: AskOption[] = [];
  for (const raw of rawOptions as unknown[]) {
    if (raw === null || typeof raw !== "object") return undefined;
    const { label, description } = raw as Record<string, unknown>;
    const name = typeof label === "string" ? askable(label) : undefined;
    if (!name) return undefined;
    if (description !== undefined && description !== null && typeof description !== "string")
      return undefined;
    const text = askable(description ?? "");
    if (text === undefined) return undefined;
    options.push({ label: name, description: text === "" ? null : text });
  }
  const labels = options.map((option) => option.label);
  if (new Set(labels).size !== labels.length) return undefined;
  if (mode !== "text" && options.length === 0) return undefined;
  const rawRecommended = value["recommended"] ?? [];
  if (!Array.isArray(rawRecommended) || !rawRecommended.every((label) => typeof label === "string"))
    return undefined;
  const known = rawRecommended.map((label) => label.trim());
  // A recommendation naming no option is dropped, not an error: the question is still askable.
  const recommended = labels.filter((label) => known.includes(label));
  const timeout = value["timeoutSeconds"] ?? null;
  if (
    timeout !== null &&
    (typeof timeout !== "number" ||
      !Number.isInteger(timeout) ||
      timeout < 1 ||
      timeout > MAX_TIMEOUT_SECONDS)
  )
    return undefined;
  return {
    question,
    mode: mode as AskMode,
    options: mode === "text" ? [] : options,
    recommended:
      mode === "single" ? recommended.slice(0, 1) : mode === "multiple" ? recommended : [],
    timeoutSeconds: timeout,
  };
}

/** What the person gave: the options they ticked and, for a text question or "Other", their words. */
export interface AskAnswer {
  readonly selected: readonly string[];
  readonly text: string;
}

interface AskSettings {
  readonly enabled: boolean;
  /** Seconds a question without its own timeout waits; 0 waits for ever. */
  readonly timeoutSeconds: number;
  /** Longest time limit a question of the model may have; 0 lets no question time out. */
  readonly maxTimeoutSeconds?: number;
  /** Minutes with no interactive client attached before a question without a deadline is skipped; 0 never skips. */
  readonly unattendedMinutes?: number;
}

/** Minutes without an attached client before a waiting question is skipped, unless configured. */
const DEFAULT_UNATTENDED_MINUTES = 10;
const WATCH_INTERVAL_MS = 5000;
/** How often a deadline is compared with the wall clock, which a sleeping machine moves and timers do not. */
const CLOCK_CHECK_MS = 5000;

type AskResult = {
  readonly outcome: Exclude<AskOutcome, "cancelled">;
  readonly selected: readonly string[];
  readonly text: string | null;
};

type AskRequest = Extract<ActivityEvent, { kind: "ask.requested" }>;

type Pending = {
  readonly args: AskArguments;
  readonly sessionKey: string;
  readonly request: AskRequest;
  readonly settle: (result: AskResult | "cancelled") => void;
  /** Stops the time limit: the question waits for its answer. */
  readonly hold: () => void;
};

type AskVerdict = "accepted" | "unknown" | "invalid";

/**
 * The questions the model has asked and nobody has answered. A question waits for the person, its
 * deadline, or the stop of its run, whichever comes first; the broker owns nothing durable.
 */
export class AskBroker {
  settings: AskSettings = { enabled: true, timeoutSeconds: 0 };
  /** Whether some interactive client is attached; the service sets it, absent means always. */
  attached: () => boolean = () => true;
  readonly #pending = new Map<string, Pending>();
  #watch: NodeJS.Timeout | undefined;
  #detachedSince: number | null = null;

  configure(settings: AskSettings): void {
    this.settings = settings;
  }

  /** The questions of one conversation still waiting, so a client attaching late can show them. */
  pendingFor(identity: EventHistoryIdentity): readonly AskRequest[] {
    const key = todoSessionKey(identity);
    return [...this.#pending.values()].filter((p) => p.sessionKey === key).map((p) => p.request);
  }

  /** Cancels one host asker's questions in a conversation: its run stopped, nobody waits for them. */
  withdraw(identity: EventHistoryIdentity, originId: string): void {
    const key = todoSessionKey(identity);
    for (const pending of this.#pending.values())
      if (pending.sessionKey === key && pending.request.origin?.id === originId)
        pending.settle("cancelled");
  }

  /** Skips every deadline-less question once no client has been attached for the configured time. */
  #sweep(): void {
    if (this.#pending.size === 0) {
      this.#stopWatch();
      return;
    }
    if (this.attached()) {
      this.#detachedSince = null;
      return;
    }
    const now = Date.now();
    this.#detachedSince ??= now;
    const minutes = this.settings.unattendedMinutes ?? DEFAULT_UNATTENDED_MINUTES;
    if (minutes <= 0 || now - this.#detachedSince < minutes * 60_000) return;
    for (const pending of this.#pending.values()) {
      if (pending.request.deadline === null)
        pending.settle({ outcome: "skipped", selected: [], text: null });
    }
  }

  #stopWatch(): void {
    clearInterval(this.#watch);
    this.#watch = undefined;
    this.#detachedSince = null;
  }

  /** Publishes the question and waits for its answer; `cancelled` when `signal` aborts first. */
  ask(input: {
    readonly sink: (event: ActivityEvent) => void;
    readonly scope: JournalScope;
    readonly callId: string;
    readonly args: AskArguments;
    readonly signal?: AbortSignal;
    /** Only the host sets this, to show the question as its own permission request. */
    readonly origin?: { readonly id: string; readonly origin: string };
    /** Only the host sets this: the settings change the person is asked to approve. */
    readonly change?: SettingChange;
    /** Only the host sets this, when it ignores a timed-out result and asks again later. */
    readonly timeoutAnswersNothing?: true;
  }): Promise<AskResult | "cancelled"> {
    const { args, scope, callId, sink, signal } = input;
    const askId = randomUUID();
    const seconds = args.timeoutSeconds ?? this.settings.timeoutSeconds;
    const deadline = seconds > 0 ? Date.now() + seconds * 1000 : null;
    const ids = { clientId: scope.clientId, submissionId: scope.submissionId, callId, askId };
    if (signal?.aborted) return Promise.resolve("cancelled");
    let resolve!: (result: AskResult | "cancelled") => void;
    // The target lib predates Promise.withResolvers.
    const promise = new Promise<AskResult | "cancelled">((accept) => {
      resolve = accept;
    });
    let timer: NodeJS.Timeout | undefined;
    const settle = (result: AskResult | "cancelled"): void => {
      if (!this.#pending.delete(askId)) return;
      if (this.#pending.size === 0) this.#stopWatch();
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      sink({
        kind: "ask.resolved",
        ...ids,
        outcome: result === "cancelled" ? "cancelled" : result.outcome,
      });
      resolve(result);
    };
    const onAbort = (): void => settle("cancelled");
    const request: AskRequest = {
      kind: "ask.requested",
      ...ids,
      mode: args.mode,
      question: args.question,
      options: args.options,
      recommended: args.recommended,
      deadline,
      ...(input.timeoutAnswersNothing ? { timeoutAnswersNothing: true } : {}),
      ...(input.origin ? { origin: input.origin } : {}),
      ...(input.change ? { change: input.change } : {}),
    };
    const entry: Pending = {
      args,
      sessionKey: todoSessionKey(scope.identity),
      request,
      settle,
      hold: () => {
        // A question asked again after a timeout keeps its limit: nobody is answered by it.
        if (input.timeoutAnswersNothing) return;
        clearTimeout(timer);
        this.#pending.set(askId, { ...entry, request: { ...request, deadline: null } });
      },
    };
    this.#pending.set(askId, entry);
    this.#watch ??= setInterval(() => this.#sweep(), WATCH_INTERVAL_MS);
    this.#watch.unref();
    signal?.addEventListener("abort", onAbort, { once: true });
    const expire = (at: number): void => {
      const left = at - Date.now();
      if (left <= 0) settle({ outcome: "timed-out", selected: args.recommended, text: null });
      else timer = setTimeout(() => expire(at), Math.min(left, CLOCK_CHECK_MS));
    };
    if (deadline !== null) expire(deadline);
    sink(request);
    return promise;
  }

  /** The person started on the question: it no longer answers itself. False when it is gone. */
  hold(askId: string): boolean {
    const pending = this.#pending.get(askId);
    pending?.hold();
    return pending !== undefined;
  }

  /** Delivers the person's answer; null `answer` skips the question. */
  answer(askId: string, answer: AskAnswer | null): AskVerdict {
    const pending = this.#pending.get(askId);
    if (pending === undefined) return "unknown";
    if (answer === null) {
      pending.settle({ outcome: "skipped", selected: [], text: null });
      return "accepted";
    }
    const { args } = pending;
    const text = answer.text.trim();
    const labels = new Set(args.options.map((option) => option.label));
    const valid =
      text.length <= MAX_ANSWER_TEXT &&
      answer.selected.every((label) => labels.has(label)) &&
      new Set(answer.selected).size === answer.selected.length &&
      (args.mode !== "single" || answer.selected.length <= 1) &&
      (args.mode !== "text" || answer.selected.length === 0) &&
      answer.selected.length + text.length > 0;
    if (!valid) return "invalid";
    pending.settle({
      outcome: "answered",
      selected: answer.selected,
      text: text === "" ? null : text,
    });
    return "accepted";
  }
}

export type AskToolResult =
  | { readonly status: "completed"; readonly operation: "ask"; readonly value: ControlObject }
  | { readonly status: "denied"; readonly reason: "policy" | "stopped" }
  | { readonly status: "reconcile"; readonly reason: "prior-effect" };

/** Runs one `ask` call as a journaled effect: nothing but the person's words changes anywhere. */
export async function executeAsk(input: {
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly callId: string;
  readonly args: AskArguments;
  readonly broker: AskBroker;
  readonly sink: ((event: ActivityEvent) => void) | undefined;
  /** Keeps the question and answer as the call's original, so the saved transcript can show it again. */
  readonly originals?: OriginalStore | undefined;
  /** Masks the typed answer before it is kept. */
  readonly redact?: ((text: string) => string) | undefined;
  readonly signal: AbortSignal | undefined;
}): Promise<AskToolResult> {
  const { journal, scope, callId, args, broker, sink, signal } = input;
  if (!broker.settings.enabled || sink === undefined) return { status: "denied", reason: "policy" };
  const operation = {
    kind: "ask",
    question: args.question,
    mode: args.mode,
    options: args.options.map((option) => ({ ...option })),
    recommended: [...args.recommended],
    timeoutSeconds: args.timeoutSeconds,
  };
  const intent = await journal.recordIntent(scope, callId, operation);
  if (!intent.created) return { status: "reconcile", reason: "prior-effect" };
  const { timeoutSeconds, maxTimeoutSeconds = MAX_TIMEOUT_SECONDS } = broker.settings;
  const limit = Math.min(args.timeoutSeconds ?? timeoutSeconds, maxTimeoutSeconds);
  const result = await broker.ask({
    sink,
    scope,
    callId,
    args: { ...args, timeoutSeconds: limit },
    ...(signal ? { signal } : {}),
  });
  if (result !== "cancelled" && input.originals && intent.effect) {
    try {
      await input.originals.capture(intent.effect, {
        operation,
        result: {
          status: "completed",
          operation: "ask",
          value: {
            outcome: result.outcome,
            question: args.question,
            selected: [...result.selected],
            text: result.text === null ? null : (input.redact?.(result.text) ?? result.text),
          },
        },
      });
    } catch {
      // The card is a convenience; the answer still reaches the model.
    }
  }
  const settled = await journal.recordResult(
    scope,
    callId,
    result === "cancelled" ? "cancelled" : "completed",
  );
  if (!settled.created) return { status: "reconcile", reason: "prior-effect" };
  if (result === "cancelled") return { status: "denied", reason: "stopped" };
  return {
    status: "completed",
    operation: "ask",
    value: {
      outcome: result.outcome,
      question: args.question,
      selected: [...result.selected],
      text: result.text,
    },
  };
}
