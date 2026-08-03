/** Pure state and projection rules for the branch comparison review workspace. */

export type ReviewFocus = "destination" | "source" | "ticket" | "overview";

export interface ReviewBranch {
  readonly ref: string;
  readonly current?: boolean;
  readonly default?: boolean;
}

export interface ReviewFileStat {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface ReviewDiffOverview {
  readonly files: readonly ReviewFileStat[];
  readonly capped: boolean;
}

export interface ReviewTicketCapability {
  readonly trustedProject: boolean;
  readonly integrationAvailable: boolean;
}

export interface ReviewTicketField {
  readonly available: boolean;
  readonly message: string;
}

export interface ReviewSelectorState {
  readonly query: string;
  readonly selected: string | undefined;
}

export interface ReviewWorkspaceState {
  readonly destination: ReviewSelectorState;
  readonly source: ReviewSelectorState;
  readonly focus: ReviewFocus;
  readonly ticket: string | undefined;
}

export interface ReviewWorkspaceProjection {
  readonly destination: readonly ReviewBranch[];
  readonly source: readonly ReviewBranch[];
  readonly comparison: string | undefined;
  readonly ticket: ReviewTicketField;
  readonly overview: {
    readonly filesChanged: number;
    readonly additions: number;
    readonly deletions: number;
    readonly files: readonly ReviewFileStat[];
    readonly capped: boolean;
  };
  readonly validation: ReviewWorkspaceValidation;
}

export type ReviewWorkspaceValidation =
  | { readonly kind: "ready"; readonly destination: string; readonly source: string }
  | { readonly kind: "missing-destination" }
  | { readonly kind: "missing-source" }
  | { readonly kind: "unknown-destination"; readonly ref: string }
  | { readonly kind: "unknown-source"; readonly ref: string }
  | { readonly kind: "invalid-ticket"; readonly reason: string }
  | { readonly kind: "ticket-unavailable"; readonly reason: string };

function normalizeRef(ref: string): string {
  return ref.trim();
}

/** Sort stable branch facts: default, current, then locale-independent ref bytes. */
export function orderReviewBranches(branches: readonly ReviewBranch[]): readonly ReviewBranch[] {
  const unique = new Map<string, ReviewBranch>();
  for (const branch of branches) {
    const ref = normalizeRef(branch.ref);
    if (ref === "") continue;
    const previous = unique.get(ref);
    const current = branch.current || previous?.current;
    const isDefault = branch.default || previous?.default;
    unique.set(ref, {
      ref,
      ...(current ? { current } : {}),
      ...(isDefault ? { default: isDefault } : {}),
    });
  }
  const ordered: ReviewBranch[] = [];
  for (const branch of unique.values()) {
    const index = ordered.findIndex((candidate) => compareBranches(branch, candidate) < 0);
    if (index === -1) ordered.push(branch);
    else ordered.splice(index, 0, branch);
  }
  return ordered;
}

function compareBranches(left: ReviewBranch, right: ReviewBranch): number {
  const priority =
    Number(Boolean(right.default)) - Number(Boolean(left.default)) ||
    Number(Boolean(right.current)) - Number(Boolean(left.current));
  return priority !== 0 ? priority : left.ref < right.ref ? -1 : left.ref > right.ref ? 1 : 0;
}

function fuzzyScore(query: string, value: string): number | undefined {
  let score = 0;
  let cursor = 0;
  for (const needle of query.toLowerCase()) {
    const found = value.toLowerCase().indexOf(needle, cursor);
    if (found === -1) return undefined;
    score += found === cursor ? 3 : 1;
    cursor = found + 1;
  }
  return score;
}

/** Fuzzy filtering preserves deterministic branch order for tied matches. */
export function filterReviewBranches(
  branches: readonly ReviewBranch[],
  query: string,
): readonly ReviewBranch[] {
  const trimmed = query.trim();
  const ordered = orderReviewBranches(branches);
  if (trimmed === "") return ordered;
  const matches: { branch: ReviewBranch; score: number }[] = [];
  for (const branch of ordered) {
    const score = fuzzyScore(trimmed, branch.ref);
    if (score === undefined) continue;
    const match = { branch, score };
    const insertion = matches.findIndex((candidate) => candidate.score < match.score);
    if (insertion === -1) matches.push(match);
    else matches.splice(insertion, 0, match);
  }
  return matches.map((match) => match.branch);
}

/** Derive ticket field without discovering or exposing integration credentials. */
export function reviewTicketField(
  capability: ReviewTicketCapability | undefined,
): ReviewTicketField {
  if (capability?.trustedProject !== true) {
    return {
      available: false,
      message: "ticket field unavailable: trust this project to use its integration",
    };
  }
  if (capability.integrationAvailable !== true) {
    return {
      available: false,
      message: "ticket field unavailable: no configured project integration",
    };
  }
  return { available: true, message: "optional ticket key" };
}

export function validateReviewTicket(ticket: string): string | undefined {
  if (ticket.trim() === "") return undefined;
  if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(ticket.trim()))
    return "ticket key must look like PROJ-123";
  return undefined;
}

function selectedOrDefault(
  branches: readonly ReviewBranch[],
  selected: string | undefined,
  preferred: "default" | "current",
): string | undefined {
  if (selected !== undefined) return selected;
  return branches.find((branch) => branch[preferred])?.ref;
}

export function createReviewWorkspaceState(
  branches: readonly ReviewBranch[],
): ReviewWorkspaceState {
  const ordered = orderReviewBranches(branches);
  return {
    destination: { query: "", selected: selectedOrDefault(ordered, undefined, "default") },
    source: { query: "", selected: selectedOrDefault(ordered, undefined, "current") },
    focus: "destination",
    ticket: undefined,
  };
}

function selectorFor(
  state: ReviewWorkspaceState,
  focus: "destination" | "source",
): ReviewSelectorState {
  return state[focus];
}

/** Apply one selector query or selection without touching its peer selector. */
export function updateReviewSelector(
  state: ReviewWorkspaceState,
  focus: "destination" | "source",
  change: Partial<ReviewSelectorState>,
): ReviewWorkspaceState {
  const selector = selectorFor(state, focus);
  return {
    ...state,
    [focus]: {
      query: change.query ?? selector.query,
      selected: change.selected ?? selector.selected,
    },
    focus,
  };
}

function validateRef(
  ref: string | undefined,
  branches: readonly ReviewBranch[],
  side: "destination" | "source",
): ReviewWorkspaceValidation | undefined {
  if (ref === undefined || ref === "") {
    return { kind: side === "destination" ? "missing-destination" : "missing-source" };
  }
  if (!branches.some((branch) => branch.ref === ref)) {
    return {
      kind: side === "destination" ? "unknown-destination" : "unknown-source",
      ref,
    };
  }
  return undefined;
}

function validateWorkspace(
  branches: readonly ReviewBranch[],
  state: ReviewWorkspaceState,
  ticket: ReviewTicketField,
): ReviewWorkspaceValidation {
  const destinationProblem = validateRef(state.destination.selected, branches, "destination");
  if (destinationProblem !== undefined) return destinationProblem;
  const sourceProblem = validateRef(state.source.selected, branches, "source");
  if (sourceProblem !== undefined) return sourceProblem;
  const selectedDestination = state.destination.selected;
  const selectedSource = state.source.selected;
  if (selectedDestination === undefined) return { kind: "missing-destination" };
  if (selectedSource === undefined) return { kind: "missing-source" };
  if (state.ticket !== undefined && state.ticket.trim() !== "" && !ticket.available) {
    return { kind: "ticket-unavailable", reason: ticket.message };
  }
  const ticketProblem = validateReviewTicket(state.ticket ?? "");
  if (ticketProblem !== undefined) return { kind: "invalid-ticket", reason: ticketProblem };
  return { kind: "ready", destination: selectedDestination, source: selectedSource };
}

/** Project state into view facts. Comparison always names three-dot direction. */
export function projectReviewWorkspace(
  branches: readonly ReviewBranch[],
  state: ReviewWorkspaceState,
  overview: ReviewDiffOverview,
  capability?: ReviewTicketCapability,
): ReviewWorkspaceProjection {
  const ordered = orderReviewBranches(branches);
  const ticket = reviewTicketField(capability);
  const validation = validateWorkspace(ordered, state, ticket);
  const files = overview.files.map((file) => ({
    path: file.path,
    additions: Math.max(0, file.additions),
    deletions: Math.max(0, file.deletions),
  }));
  return {
    destination: filterReviewBranches(ordered, state.destination.query),
    source: filterReviewBranches(ordered, state.source.query),
    comparison:
      validation.kind === "ready" ? `${validation.destination}...${validation.source}` : undefined,
    ticket,
    overview: {
      filesChanged: files.length,
      additions: files.reduce((total, file) => total + file.additions, 0),
      deletions: files.reduce((total, file) => total + file.deletions, 0),
      files,
      capped: overview.capped,
    },
    validation,
  };
}
