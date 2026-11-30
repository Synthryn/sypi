import {
  readHunks,
  type ShownHunk,
} from "../../../../../packages/runtime/src/service/approval-hunks.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { maskPatchForDisplay } from "../../redaction.ts";
import type { ApprovalReview } from "../../runtime/control.ts";
import type { ApprovalDetail } from "../../state/entities.ts";
import { createStore, type Store } from "../../state/create-store.ts";

/** The changes of an edit that can be kept one by one, and which of them hide a secret. */
export interface ReviewPlan {
  readonly hunks: readonly ShownHunk[];
  /** Changes whose text was masked for display; a mask must never be written back into the file. */
  readonly masked: readonly number[];
}

/** The plan for an approval's change; `undefined` when it is not offered change by change. */
export function planReview(
  detail: ApprovalDetail | undefined,
  config: SypiConfig,
): ReviewPlan | undefined {
  const change = detail?.diff;
  const settings = config.approvals;
  if (
    detail === undefined ||
    change === undefined ||
    !settings.enabled ||
    !settings.showDiff ||
    !settings.reviewEnabled ||
    change.truncated ||
    (detail.tool !== "edit" && detail.tool !== "replace")
  )
    return undefined;
  const file = change.patch.split("\n", 1)[0]?.replace(/^--- /u, "") ?? "";
  const hunks = readHunks(maskPatchForDisplay(change.patch, file, config));
  if (hunks.length < settings.reviewMinHunks) return undefined;
  const sent = readHunks(change.patch);
  const masked = hunks.flatMap((hunk, at) =>
    change.masked?.includes(at) === true || hunk.newText !== sent[at]?.newText ? [at] : [],
  );
  return { hunks, masked };
}

/** One edit approval being reviewed change by change. */
export interface ReviewState {
  /** The approval under review; `undefined` when none is. */
  readonly approvalId: string | undefined;
  /** The new text each change has in the model's edit, to tell a rewrite from an untouched change. */
  readonly originals: readonly string[];
  readonly kept: readonly boolean[];
  /** Text typed in place of a change's new text, by change number. */
  readonly typed: Readonly<Record<number, string>>;
  readonly cursor: number;
  readonly editing: boolean;
}

const CLOSED: ReviewState = {
  approvalId: undefined,
  originals: [],
  kept: [],
  typed: {},
  cursor: 0,
  editing: false,
};

export interface Review {
  readonly state: Store<ReviewState>;
  /** Starts reviewing `approvalId` (once; asking again for the open one changes nothing). */
  open(approvalId: string, originals: readonly string[], keepAll: boolean): void;
  close(): void;
  move(delta: 1 | -1): void;
  toggle(): void;
  /** Moves the cursor to change `at` and keeps or drops it. */
  pick(at: number): void;
  keepAll(kept: boolean): void;
  startEdit(): void;
  stopEdit(): void;
  type(text: string): void;
  /** Puts the model's text back into the change under the cursor. */
  undoTyped(): void;
  /** What to answer with: the kept changes and the rewrites among them; `undefined` when no review is open for `approvalId`. */
  selection(approvalId: string): ApprovalReview | undefined;
}

export function createReview(): Review {
  const state = createStore<ReviewState>(CLOSED);
  const update = (change: (current: ReviewState) => Partial<ReviewState>): void =>
    state.set({ ...state.get(), ...change(state.get()) });
  return {
    state,
    open(approvalId, originals, keepAll) {
      if (state.get().approvalId === approvalId) return;
      state.set({ ...CLOSED, approvalId, originals, kept: originals.map(() => keepAll) });
    },
    close() {
      if (state.get().approvalId !== undefined) state.set(CLOSED);
    },
    move: (delta) =>
      update(({ cursor, kept }) => ({
        cursor: Math.min(kept.length - 1, Math.max(0, cursor + delta)),
        editing: false,
      })),
    toggle: () =>
      update(({ kept, cursor }) => ({ kept: kept.map((on, at) => (at === cursor ? !on : on)) })),
    pick: (at) =>
      update(({ kept }) => ({
        cursor: at,
        editing: false,
        kept: kept.map((on, index) => (index === at ? !on : on)),
      })),
    keepAll: (value) => update(({ kept }) => ({ kept: kept.map(() => value) })),
    startEdit: () => update(({ kept, cursor }) => (kept[cursor] === true ? { editing: true } : {})),
    stopEdit: () => update(() => ({ editing: false })),
    type: (text) => update(({ typed, cursor }) => ({ typed: { ...typed, [cursor]: text } })),
    undoTyped: () =>
      update(({ typed, cursor }) => ({
        typed: Object.fromEntries(Object.entries(typed).filter(([at]) => Number(at) !== cursor)),
      })),
    selection(approvalId) {
      const { approvalId: open, kept, typed, originals } = state.get();
      if (open !== approvalId) return undefined;
      const accepted = kept.flatMap((on, at) => (on ? [at] : []));
      const edits = accepted.flatMap((hunk) => {
        const text = typed[hunk];
        return text === undefined || text === originals[hunk] ? [] : [{ hunk, text }];
      });
      return { accepted, edits };
    },
  };
}
