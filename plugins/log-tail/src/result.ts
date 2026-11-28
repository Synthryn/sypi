/** A refusal before anything ran; it reaches the model as a result, not a failure. */
export class Refusal extends Error {}

/** What tail.read returns. */
export interface Result {
  readonly type: string;
  readonly summary: string;
  /** What was read: a tail's name or a file. */
  readonly source: string;
  readonly status: "ok" | "refused";
  /** The lines, one per row, each starting with its number in brackets. */
  readonly text: string;
  readonly matched: number;
  readonly truncated: boolean;
  readonly refused: boolean;
}

export const clip = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;

/** The output schema's limits: a result past them would be refused as a whole. */
export const blank = (over: Partial<Result>): Result => ({
  type: "tail",
  summary: "",
  source: "",
  status: "ok",
  text: "",
  matched: 0,
  truncated: false,
  refused: false,
  ...over,
  ...(over.text === undefined ? {} : { text: clip(over.text, 65000) }),
  ...(over.summary === undefined ? {} : { summary: clip(over.summary, 512) }),
  ...(over.source === undefined ? {} : { source: clip(over.source, 512) }),
});

/**
 * What the model sees when a call is refused before anything ran. A failed invocation is shown to it
 * only as "denied by policy", so the reason travels in an ordinary result instead.
 */
export const refusal = (reason: string): Result =>
  blank({ type: "refused", status: "refused", summary: reason, text: reason, refused: true });
