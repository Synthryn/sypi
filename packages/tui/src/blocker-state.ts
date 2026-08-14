/** State contract for the one blocker that owns the interactive footer. */

export type TuiBlockerKind = "none" | "permission" | "question" | "location" | "composer";

export interface TuiQuestionField {
  readonly id: string;
  readonly label: string;
  readonly value: string;
}

export type TuiBlockerState =
  | { readonly kind: "none" }
  | {
      readonly kind: "permission";
      readonly id: string;
      readonly tool: string;
      readonly message: string;
    }
  | {
      readonly kind: "question";
      readonly id: string;
      readonly prompt: string;
      readonly fields: readonly TuiQuestionField[];
    }
  | {
      readonly kind: "location";
      readonly id: string;
      readonly path: string;
      readonly message: string;
    }
  | {
      readonly kind: "composer";
      readonly id: string;
      readonly draft: string;
      readonly placeholder: string;
    };

export type TuiActiveBlocker = Exclude<TuiBlockerState, { readonly kind: "none" }>;

function priority(kind: TuiBlockerKind): number {
  switch (kind) {
    case "permission":
      return 4;
    case "question":
      return 3;
    case "location":
      return 2;
    case "composer":
      return 1;
    case "none":
      return 0;
  }
}

function blockerId(blocker: TuiBlockerState): string {
  return blocker.kind === "none" ? "" : blocker.id;
}

/** Higher-priority blockers must own the footer before lower-priority input. */
export function tuiBlockerPriority(blocker: TuiBlockerState): number {
  return priority(blocker.kind);
}

/** Pick one stable footer owner from root and child blocker requests. */
export function selectTuiBlocker(blockers: readonly TuiBlockerState[]): TuiBlockerState {
  let selected: TuiBlockerState = { kind: "none" };
  for (const candidate of blockers) {
    if (candidate.kind === "none") continue;
    const selectedPriority = priority(selected.kind);
    const candidatePriority = priority(candidate.kind);
    if (
      candidatePriority > selectedPriority ||
      (candidatePriority === selectedPriority && blockerId(candidate) < blockerId(selected))
    ) {
      selected = candidate;
    }
  }
  return selected;
}
