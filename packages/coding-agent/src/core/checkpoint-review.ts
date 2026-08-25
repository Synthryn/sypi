/** Read-only branch-review preparation over an injected command runner. */

/** The keyword separating the two sides of `<base> against <compare>`. */
export const AGAINST = "against";

const TICKET_PREFIX = "ticket:";
const DIFF_LINE_BUDGET = 400;
const SECTION_MIN_LINES = 4;

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

/** Runs one command and resolves with its result, including non-zero exits. */
export type CommandRunner = (command: string, args: string[]) => Promise<CommandResult>;

export interface ReviewRefs {
  readonly base: string | undefined;
  readonly compare: string | undefined;
}

export interface TicketExtraction {
  readonly ticket: string | undefined;
  readonly rest: string;
}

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

export function validateTicket(ticket: string): string | undefined {
  const trimmed = ticket.trim();
  if (trimmed === "") return "ticket cannot be empty — use ticket:<KEY>, e.g. ticket:PROJ-123";
  if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(trimmed)) {
    return `ticket must look like a Jira key (e.g. PROJ-123) — got "${trimmed}"`;
  }
  return undefined;
}

export function parseReviewArgs(raw: string): ReviewRefs {
  const trimmed = raw.trim();
  if (trimmed === "") return { base: undefined, compare: undefined };
  const tokens = trimmed.split(/\s+/);
  const index = tokens.findIndex((token) => token.toLowerCase() === AGAINST);
  if (index === -1) return { base: trimmed, compare: undefined };
  const base = tokens.slice(0, index).join(" ").trim();
  const compare = tokens
    .slice(index + 1)
    .join(" ")
    .trim();
  return { base: base === "" ? undefined : base, compare: compare === "" ? undefined : compare };
}

interface DiffSection {
  readonly path: string | undefined;
  readonly lines: readonly string[];
}

function splitDiffSections(diff: string): DiffSection[] {
  const sections: DiffSection[] = [];
  let current: { path: string | undefined; lines: string[] } | undefined;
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

export function budgetDiff(
  diff: string,
  base: string,
  compare: string,
  lineBudget = DIFF_LINE_BUDGET,
): string {
  if (diff.split("\n").length <= lineBudget) return diff;
  const sections = splitDiffSections(diff);
  const shown = new Map<DiffSection, readonly string[]>();
  const order = sections.slice().toSorted((left, right) => left.lines.length - right.lines.length);
  let remaining = lineBudget;
  let left = order.length;
  for (const section of order) {
    const share = Math.max(Math.floor(remaining / left), SECTION_MIN_LINES);
    left -= 1;
    if (section.lines.length <= share) {
      shown.set(section, section.lines);
      remaining = Math.max(remaining - section.lines.length, 0);
      continue;
    }
    const visible = section.lines.slice(0, share);
    const scope = section.path === undefined ? "" : ` -- ${section.path}`;
    visible.push(
      `… (${section.lines.length - share} line(s) hidden — run \`git diff ${base}...${compare}${scope}\` for this file's full diff)`,
    );
    shown.set(section, visible);
    remaining = Math.max(remaining - visible.length, 0);
  }
  return sections.map((section) => (shown.get(section) ?? section.lines).join("\n")).join("\n");
}

export function buildReviewRequest(
  base: string,
  compare: string,
  diff: string,
  ticket?: string,
): string {
  const ticketInstruction =
    ticket === undefined
      ? ""
      : ` The author says this addresses ticket ${ticket}; use any available project context to check whether the diff satisfies its acceptance criteria, and call out any gaps or scope mismatch.`;
  return `Perform a focused code review of the diff below — it is what \`${compare}\` adds over \`${base}\` (three-dot / merge-base view).${ticketInstruction} Report correctness bugs, risky or incomplete changes, and concrete improvements; skip praise and do not restate the diff back to me. Every changed file appears below, but a large file may be cut short with a "hidden" note — before reviewing such a file, run \`git diff ${base}...${compare} -- <path>\` to read it in full.\n\n${diff}`;
}

export type ReviewPreparation =
  | {
      readonly kind: "ready";
      readonly base: string;
      readonly compare: string;
      readonly request: string;
    }
  | { readonly kind: "empty"; readonly base: string; readonly compare: string }
  | { readonly kind: "refused"; readonly reason: string };

export interface ReviewRequestInput {
  readonly run: CommandRunner;
  readonly cwd: string;
  readonly base: string;
  readonly compare: string;
  readonly ticket?: string;
  readonly reviewDiffLines?: number;
}

export async function prepareReview(input: ReviewRequestInput): Promise<ReviewPreparation> {
  const diff = await input.run("git", [
    "-C",
    input.cwd,
    "diff",
    `${input.base}...${input.compare}`,
  ]);
  if (diff.code !== 0) {
    const detail = diff.stderr.trim() === "" ? `git exited ${diff.code}` : diff.stderr.trim();
    return { kind: "refused", reason: `diff failed — ${detail}` };
  }
  const body = diff.stdout.replace(/\n+$/, "");
  if (body === "") return { kind: "empty", base: input.base, compare: input.compare };
  return {
    kind: "ready",
    base: input.base,
    compare: input.compare,
    request: buildReviewRequest(
      input.base,
      input.compare,
      budgetDiff(body, input.base, input.compare, input.reviewDiffLines),
      input.ticket,
    ),
  };
}

export type ReviewRefusal =
  | { readonly code: "no-current-branch" }
  | { readonly code: "no-default-branch" }
  | { readonly code: "missing-base"; readonly ref: string }
  | { readonly code: "missing-compare"; readonly ref: string };

export type ReviewResolution =
  | { readonly kind: "resolved"; readonly base: string; readonly compare: string }
  | { readonly kind: "unresolved"; readonly refusal: ReviewRefusal };

async function git(run: CommandRunner, cwd: string, args: string[]): Promise<CommandResult> {
  return run("git", ["-C", cwd, ...args]);
}

async function currentBranch(run: CommandRunner, cwd: string): Promise<string | undefined> {
  const head = await git(run, cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = head.stdout.trim();
  return head.code === 0 && branch !== "" ? branch : undefined;
}

async function defaultBaseBranch(run: CommandRunner, cwd: string): Promise<string | undefined> {
  const origin = await git(run, cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (origin.code === 0) {
    const branch = origin.stdout.trim().replace(/^refs\/remotes\//, "");
    if (branch !== "") return branch;
  }
  for (const name of ["main", "master"]) {
    if (
      (await git(run, cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])).code === 0
    )
      return name;
  }
  return undefined;
}

async function refExists(run: CommandRunner, cwd: string, ref: string): Promise<boolean> {
  return (await git(run, cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0;
}

export async function resolveReviewRefs(
  run: CommandRunner,
  cwd: string,
  refs: ReviewRefs,
): Promise<ReviewResolution> {
  const compare = refs.compare ?? (await currentBranch(run, cwd));
  if (compare === undefined) return { kind: "unresolved", refusal: { code: "no-current-branch" } };
  const base = refs.base ?? (await defaultBaseBranch(run, cwd));
  if (base === undefined) return { kind: "unresolved", refusal: { code: "no-default-branch" } };
  if (!(await refExists(run, cwd, base)))
    return { kind: "unresolved", refusal: { code: "missing-base", ref: base } };
  if (!(await refExists(run, cwd, compare)))
    return { kind: "unresolved", refusal: { code: "missing-compare", ref: compare } };
  return { kind: "resolved", base, compare };
}
