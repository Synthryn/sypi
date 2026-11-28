import { reviewableHunks } from "./approval-preview.ts";
import {
  applySelection,
  checkSelection,
  describeSelection,
  selectionDigest,
  type HunkSelection,
} from "./approval-hunks.ts";

/** What a person kept of a change, held until their decision names it by digest. */
export interface ReviewedSelection {
  readonly digest: string;
  /** The file text with exactly the kept hunks applied. */
  readonly replacement: string;
  /** The selection in words for the model. */
  readonly review: string;
  readonly selection: HunkSelection;
}

export type ReviewOutcome =
  | { readonly status: "kept"; readonly digest: string; readonly review: string }
  | { readonly status: "refused"; readonly reason: string };

/**
 * Selections made while a file approval waits. A selection applies only when the decision that
 * allows the approval carries its digest, so what is written is what the person reviewed.
 */
export class ApprovalReviews {
  readonly #kept = new Map<string, ReviewedSelection>();

  select(input: {
    readonly approvalId: string;
    readonly target: {
      readonly path: string;
      readonly resourcePath: string;
      readonly expectedRevision?: string | null;
      readonly replacement: string;
    };
    readonly replacementDigest: string;
    readonly masked: readonly number[];
    readonly selection: unknown;
  }): ReviewOutcome {
    const set = reviewableHunks(input.target);
    if (set === undefined)
      return { status: "refused", reason: "this change cannot be reviewed hunk by hunk" };
    const selection = checkSelection(input.selection, set.hunks.length);
    if (selection === undefined)
      return { status: "refused", reason: "the hunk selection does not match this change" };
    if (selection.accepted.length === 0)
      return { status: "refused", reason: "keep at least one hunk, or deny the change" };
    if (selection.edits.some((edit) => input.masked.includes(edit.hunk)))
      return { status: "refused", reason: "a hunk that hides a secret cannot be rewritten" };
    const digest = selectionDigest(input.replacementDigest, selection);
    const review = describeSelection(set, selection);
    this.#kept.set(input.approvalId, {
      digest,
      replacement: applySelection(set, selection),
      review,
      selection,
    });
    return { status: "kept", digest, review };
  }

  /**
   * Whether `decision` may go ahead. A digest must be the kept selection's, on an allow-once; a
   * decision with no digest is the whole change as shown, so any kept selection is dropped.
   */
  admit(approvalId: string, decision: unknown, digest: unknown): boolean {
    const kept = this.#kept.get(approvalId);
    if (digest === undefined) {
      this.#kept.delete(approvalId);
      return true;
    }
    return kept !== undefined && decision === "allow-once" && digest === kept.digest;
  }

  /** The selection an approval settles with, once; it is gone afterwards. */
  take(approvalId: string): ReviewedSelection | undefined {
    const kept = this.#kept.get(approvalId);
    this.#kept.delete(approvalId);
    return kept;
  }
}
