import { KINDS, type Configuration, type Kind } from "./config.ts";
import type { Bump, Semver } from "./semver.ts";

export interface Commit {
  readonly hash: string;
  readonly kind: Kind;
  readonly scope: string;
  readonly breaking: boolean;
  /** The text after a `BREAKING CHANGE:` footer, if there was one. */
  readonly breakingNote: string;
  /** The subject without its type prefix and trailing `(#12)`. */
  readonly description: string;
  /** Pull request and issue numbers, in order of appearance. */
  readonly refs: readonly number[];
  readonly author: string;
}

const CONVENTIONAL = /^(\w+)(?:\(([^)\n]*)\))?(!)?:\s+(.+)$/u;
const TRAILING_PR = /\s*\(#(\d+)\)\s*$/u;
const CLOSES = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/giu;
const BREAKING_FOOTER = /(?:^|\n)BREAKING[ -]CHANGE:\s*([\s\S]*?)(?=\n\n|\n[\w-]+: |$)/u;

export interface Raw {
  readonly hash: string;
  readonly parents: number;
  readonly author: string;
  readonly subject: string;
  readonly body: string;
}

/** A merge commit a hosting service made for a pull request: its number and title; otherwise undefined. */
export function pullRequestMerge(raw: Raw): { number: number; title: string } | undefined {
  if (raw.parents < 2) return undefined;
  const github = /^Merge pull request #(\d+)\b/u.exec(raw.subject);
  if (github) {
    const title = raw.body.split("\n").find((line) => line.trim() !== "");
    return { number: Number(github[1]), title: title?.trim() ?? raw.subject };
  }
  const gitea = /^Merge pull request '(.+)' \(#(\d+)\) from /u.exec(raw.subject);
  return gitea ? { number: Number(gitea[2]), title: gitea[1] ?? raw.subject } : undefined;
}

/** One commit as a changelog item; `pr` overrides subject and adds the pull request number. */
export function parseCommit(raw: Raw, pr?: { number: number; title: string }): Commit {
  let subject = (pr?.title ?? raw.subject).trim();
  const refs: number[] = pr ? [pr.number] : [];
  const trailing = TRAILING_PR.exec(subject);
  if (trailing) {
    refs.push(Number(trailing[1]));
    subject = subject.slice(0, trailing.index);
  }
  for (const m of raw.body.matchAll(CLOSES)) refs.push(Number(m[1]));
  const match = CONVENTIONAL.exec(subject);
  const type = match?.[1]?.toLowerCase();
  const kind: Kind = KINDS.includes(type as Kind) && type !== "other" ? (type as Kind) : "other";
  const conventional = match !== null && kind !== "other";
  const note = BREAKING_FOOTER.exec(raw.body)?.[1]?.replace(/\s+/gu, " ").trim() ?? "";
  return {
    hash: raw.hash,
    kind,
    scope: conventional ? (match[2]?.trim() ?? "") : "",
    breaking: (conventional && match[3] === "!") || BREAKING_FOOTER.test(raw.body),
    breakingNote: note,
    description: conventional ? (match[4] ?? subject).trim() : subject,
    refs: [...new Set(refs)],
    author: raw.author,
  };
}

/** What the commits imply for the next version, from every commit in the range (not only the listed ones). */
export function suggestBump(
  commits: readonly Commit[],
  base: Semver | undefined,
  config: Configuration,
): Bump {
  let bump: Bump = "none";
  if (commits.some((c) => c.breaking)) {
    bump = base?.major === 0 && config.preOneBreaking === "minor" ? "minor" : "major";
  } else if (commits.some((c) => c.kind === "feat")) bump = "minor";
  else if (commits.some((c) => c.kind === "fix" || c.kind === "perf" || c.kind === "revert"))
    bump = "patch";
  return bump;
}
