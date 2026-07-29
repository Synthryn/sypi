/**
 * sypi-core/review — the read-only branch review: parse what the user asked
 * for, resolve it to two refs, take the three-dot ("PR view") diff, and fit it
 * into a line budget the model can read. Nothing here writes to a repository
 * and nothing here talks to a model; the caller sends the request it gets back.
 */
import { currentBranch, defaultBaseBranch, gitIn, refExists, type CommandRunner } from "./git.ts";

/** The keyword separating the two sides of `<base> against <compare>`. */
export const AGAINST = "against";

/** `/review` token gating a ticket cross-check, e.g. `ticket:PROJ-123`. */
const TICKET_PREFIX = "ticket:";

/** Total line budget for the model-facing diff, allocated across files. */
const DIFF_LINE_BUDGET = 400;

/** Floor per file: the `diff --git`/index/`---`/`+++` header always survives truncation. */
const SECTION_MIN_LINES = 4;

export interface ReviewRefs {
  base: string | undefined;
  compare: string | undefined;
}

export interface TicketExtraction {
  ticket: string | undefined;
  rest: string;
}

/**
 * Pull an optional `ticket:<KEY>` token out of the raw args (matched
 * case-insensitively, anywhere in the string) so the remaining text can still
 * be parsed as `<base> against <compare>`.
 */
export function extractTicket(raw: string): TicketExtraction {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .filter((token) => token !== "");
  const index = tokens.findIndex((token) => token.toLowerCase().startsWith(TICKET_PREFIX));
  if (index === -1) return { ticket: undefined, rest: raw };
  const ticket = tokens[index]?.slice(TICKET_PREFIX.length);
  tokens.splice(index, 1);
  return { ticket, rest: tokens.join(" ") };
}

/** Reject a `ticket:` value that isn't shaped like an issue key (`PROJ-123`). */
export function validateTicket(ticket: string): string | undefined {
  const trimmed = ticket.trim();
  if (trimmed === "") return "ticket cannot be empty — use ticket:<KEY>, e.g. ticket:PROJ-123";
  if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(trimmed))
    return `ticket must look like a Jira key (e.g. PROJ-123) — got "${trimmed}"`;
  return undefined;
}

/**
 * Parse `<base> against <compare>` into ref names. Either side may be omitted
 * (`"main"` → base only, `"against feat"` → compare only); `against` is
 * matched case-insensitively as a standalone token.
 */
export function parseReviewArgs(raw: string): ReviewRefs {
  const trimmed = raw.trim();
  if (trimmed === "") return { base: undefined, compare: undefined };
  const tokens = trimmed.split(/\s+/);
  const idx = tokens.findIndex((token) => token.toLowerCase() === AGAINST);
  if (idx === -1) return { base: trimmed, compare: undefined };
  const base = tokens.slice(0, idx).join(" ").trim();
  const compare = tokens
    .slice(idx + 1)
    .join(" ")
    .trim();
  return {
    base: base === "" ? undefined : base,
    compare: compare === "" ? undefined : compare,
  };
}

interface DiffSection {
  /** Post-image path from the `diff --git a/<old> b/<new>` line, when parseable. */
  path: string | undefined;
  lines: string[];
}

function splitDiffSections(diff: string): DiffSection[] {
  const sections: DiffSection[] = [];
  let current: DiffSection | undefined;
  for (const line of diff.split("\n")) {
    const match = /^diff --git a\/.* b\/(.*)$/.exec(line);
    if (match !== null || current === undefined) {
      current = { path: match?.[1], lines: [] };
      sections.push(current);
    }
    current.lines.push(line);
  }
  return sections;
}

/**
 * Fit a diff into DIFF_LINE_BUDGET lines, water-filling smallest-file-first:
 * small files stay whole, large ones truncate with a per-file fetch hint.
 * Every file's header always survives, even if that overruns the budget.
 */
export function budgetDiff(diff: string, base: string, compare: string): string {
  if (diff.split("\n").length <= DIFF_LINE_BUDGET) return diff;
  const sections = splitDiffSections(diff);
  const shownBySection = new Map<DiffSection, string[]>();
  const order = sections.toSorted((a, b) => a.lines.length - b.lines.length);
  let remaining = DIFF_LINE_BUDGET;
  let left = order.length;
  for (const section of order) {
    const share = Math.max(Math.floor(remaining / left), SECTION_MIN_LINES);
    left -= 1;
    if (section.lines.length <= share) {
      shownBySection.set(section, section.lines);
      remaining = Math.max(remaining - section.lines.length, 0);
      continue;
    }
    const shown = section.lines.slice(0, share);
    const hidden = section.lines.length - share;
    const scope = section.path === undefined ? "" : ` -- ${section.path}`;
    shown.push(
      `… (${hidden} line(s) hidden — run \`git diff ${base}...${compare}${scope}\` for this file's full diff)`,
    );
    shownBySection.set(section, shown);
    remaining = Math.max(remaining - shown.length, 0);
  }
  return sections
    .map((section) => (shownBySection.get(section) ?? section.lines).join("\n"))
    .join("\n");
}

/**
 * The model-facing review instruction wrapping the diff. Meant to be sent
 * invisibly, so the diff feeds the model but never lands in the visible
 * transcript — only the review the model writes back does.
 */
export function buildReviewRequest(
  base: string,
  compare: string,
  diff: string,
  ticket?: string,
): string {
  const ticketInstruction =
    ticket === undefined
      ? ""
      : ` The author says this addresses Jira ticket ${ticket} — call the \`atlassian\` tool ` +
        `(op:get_issue, key:${ticket}) to fetch its summary, description, and acceptance ` +
        `criteria, then check whether the diff actually satisfies what the ticket asks for and ` +
        `call out any gaps or scope mismatch.`;
  return (
    `Perform a focused code review of the diff below — it is what \`${compare}\` adds over ` +
    `\`${base}\` (three-dot / merge-base view).${ticketInstruction} Report correctness bugs, ` +
    `risky or incomplete changes, and concrete improvements; skip praise and do not restate the ` +
    `diff back to me. Every changed file appears below, but a large file may be cut short with a ` +
    `"hidden" note — before reviewing such a file, run \`git diff ${base}...${compare} -- <path>\` ` +
    `to read it in full.\n\n${diff}`
  );
}

/**
 * `ready` carries the request to send. Every other kind is a refusal the caller
 * reports verbatim — the reason is written for a human, not a log.
 */
export type ReviewPreparation =
  | { kind: "ready"; base: string; compare: string; request: string }
  | { kind: "empty"; base: string; compare: string }
  | { kind: "refused"; reason: string };

export interface ReviewRequestInput {
  run: CommandRunner;
  cwd: string;
  base: string;
  compare: string;
  ticket?: string;
}

/**
 * Take the three-dot diff and wrap it as a review request. Both refs must
 * already exist — {@link resolveReviewRefs} is what establishes that.
 */
export async function prepareReview(input: ReviewRequestInput): Promise<ReviewPreparation> {
  const { run, cwd, base, compare } = input;
  const diff = await gitIn(run, cwd)(["diff", `${base}...${compare}`]);
  if (diff.code !== 0) {
    const detail = diff.stderr.trim() === "" ? `git exited ${diff.code}` : diff.stderr.trim();
    return { kind: "refused", reason: `diff failed — ${detail}` };
  }
  const body = diff.stdout.replace(/\n+$/, "");
  if (body === "") return { kind: "empty", base, compare };
  return {
    kind: "ready",
    base,
    compare,
    request: buildReviewRequest(base, compare, budgetDiff(body, base, compare), input.ticket),
  };
}

/** Why refs could not be resolved. The caller words it; core only names the case. */
export type ReviewRefusal =
  | { code: "no-current-branch" }
  | { code: "no-default-branch" }
  | { code: "missing-base"; ref: string }
  | { code: "missing-compare"; ref: string };

export type ReviewResolution =
  | { kind: "resolved"; base: string; compare: string }
  | { kind: "unresolved"; refusal: ReviewRefusal };

/**
 * Fill in whichever side the user left out — compare defaults to the current
 * branch, base to the repo's default branch — and verify both exist before any
 * diff is attempted, so a typo is reported as a typo.
 */
export async function resolveReviewRefs(
  run: CommandRunner,
  cwd: string,
  refs: ReviewRefs,
): Promise<ReviewResolution> {
  const compare = refs.compare ?? (await currentBranch(run, cwd));
  if (compare === undefined) return { kind: "unresolved", refusal: { code: "no-current-branch" } };
  const base = refs.base ?? (await defaultBaseBranch(run, cwd));
  if (base === undefined) return { kind: "unresolved", refusal: { code: "no-default-branch" } };
  if (!(await refExists(run, cwd, base))) {
    return { kind: "unresolved", refusal: { code: "missing-base", ref: base } };
  }
  if (!(await refExists(run, cwd, compare))) {
    return { kind: "unresolved", refusal: { code: "missing-compare", ref: compare } };
  }
  return { kind: "resolved", base, compare };
}
