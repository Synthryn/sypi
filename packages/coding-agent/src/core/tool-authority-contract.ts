/**
 * What a policy source is asked, and what it may answer.
 *
 * The contract lives apart from the pipeline that applies it, because the two answer different
 * questions. Here: what a decider sees, what a rejection must carry, and how each class of
 * rejection behaves afterwards. In `tool-authority.ts`: the order deciders run in, what is recorded,
 * and what the agent loop is told. A decider depends on this file; nothing here depends on the
 * pipeline, so the degradation rules cannot be quietly rewritten by the code that enforces them.
 */

/**
 * How a rejection behaves. Declared as data rather than left to each decider's discretion, because
 * the whole point of deciding centrally is that the degradation rules are not the policy layer's to
 * pick.
 */
export type GateClass = "security" | "correctness" | "policy";

export interface GateClassContract {
  /** A rejection is replayed on an identical later call instead of being decided again. */
  readonly retryStable: boolean;
  /** A rejection must name what the caller can do about it. Enforced in the verdict type. */
  readonly requiresRemedy: boolean;
  /**
   * A rejection can be lifted for one call, but only by a person answering a fresh prompt. Never
   * by the caller repeating itself: repetition is not consent, and a model steered by injected text
   * repeats for free.
   */
  readonly advisoryAfterRejection: boolean;
}

/**
 * `security` never degrades and never becomes advisory, and its rejection is replayed, so a caller
 * repeating the call cannot re-litigate a decision that already stands.
 *
 * `correctness` never degrades either, and always says what would make the call answerable - but it
 * is deliberately not replayed. It is a statement about the context ("nobody can answer this here"),
 * and its remedy is usually to change that context; memoizing it would make the remedy a lie.
 *
 * `policy` rejects once with its remedy, and a caller that insists gets the question put to the
 * user rather than an automatic pass - so a convention cannot deadlock the loop, and cannot be
 * talked past either. With nobody to ask, the rejection stands.
 */
export const GATE_CLASS_CONTRACT: Readonly<Record<GateClass, GateClassContract>> = {
  security: { retryStable: true, requiresRemedy: false, advisoryAfterRejection: false },
  correctness: { retryStable: false, requiresRemedy: true, advisoryAfterRejection: false },
  policy: { retryStable: false, requiresRemedy: true, advisoryAfterRejection: true },
};

export interface AuthorityRequest {
  readonly tool: string;
  readonly toolCallId: string;
  /** The arguments that will execute, after the whole `tool_call` chain. */
  readonly args: Record<string, unknown>;
  readonly cwd: string;
  /** Honor project-scoped profile policy only after host trust resolution. */
  readonly projectTrusted?: boolean;
  /**
   * Ask the user to choose between `options`, resolving to the chosen one or `undefined` when they
   * dismiss it. Absent when no human can answer - a decider must then fail closed rather than
   * assume consent.
   */
  readonly prompt?: (title: string, options: readonly string[]) => Promise<string | undefined>;
  readonly notify: (message: string, level: "info" | "warning" | "error") => void;
}

/**
 * A rejection's shape is its class's contract in the type system: `correctness` and `policy` cannot
 * be written without the remedy their contract requires.
 */
export type AuthorityVerdict =
  | { readonly outcome: "allow" }
  | {
      readonly outcome: "reject";
      readonly gate: "security";
      readonly reason: string;
      readonly remedy?: string;
      /**
       * The question went unanswered rather than being answered no - the user dismissed the
       * prompt. Not recorded, so dismissing has no lasting effect and the next identical call
       * asks again. A decision is what the ledger holds; this is the absence of one.
       */
      readonly transient?: boolean;
    }
  | {
      readonly outcome: "reject";
      readonly gate: "correctness";
      readonly reason: string;
      readonly remedy: string;
    }
  | {
      readonly outcome: "reject";
      readonly gate: "policy";
      readonly reason: string;
      readonly remedy: string;
    };

export type CorrectnessRejection = Extract<
  AuthorityVerdict,
  { readonly outcome: "reject"; readonly gate: "correctness" }
>;

export interface AuthorityDecider {
  /** Recorded against every decision this decider makes. */
  readonly name: string;
  decide(request: AuthorityRequest): Promise<AuthorityVerdict>;
}

/** Outcome the agent loop acts on. */
export interface AuthorityDecision {
  readonly authorized: boolean;
  readonly reason?: string;
}

/** L16's `"<what> - <action>"` shape, so the model reads the remedy as the next step. */
export function rejectionText(reason: string, remedy: string | undefined): string {
  return remedy === undefined ? reason : `${reason} - ${remedy}`;
}
