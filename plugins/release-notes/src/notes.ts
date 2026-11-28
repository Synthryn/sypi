import type { Commit } from "./commits.ts";
import type { Configuration, Kind } from "./config.ts";
import type { Range } from "./range.ts";
import { nextVersion, type Bump, type Semver } from "./semver.ts";

export type Section = "breaking" | Kind;

export interface Entry {
  readonly id: string;
  readonly section: Section;
  readonly scope: string;
  readonly description: string;
  readonly note: string;
  readonly refs: readonly number[];
  readonly hash: string;
  readonly author: string;
}

/** Wording the writer role chose, by entry id, and an optional highlights paragraph. */
export interface Polish {
  readonly texts: ReadonlyMap<string, string>;
  readonly highlights: string;
}

export const HEADINGS: Readonly<Record<Section, string>> = {
  breaking: "Breaking changes",
  feat: "Features",
  fix: "Bug fixes",
  perf: "Performance",
  revert: "Reverts",
  refactor: "Refactoring",
  docs: "Documentation",
  test: "Tests",
  build: "Build",
  ci: "CI",
  style: "Style",
  chore: "Chores",
  other: "Other changes",
};
const ORDER = Object.keys(HEADINGS) as Section[];

/** The commits that are listed: breaking ones always, the others when their type is in `include`. */
export function entriesOf(commits: readonly Commit[], config: Configuration): Entry[] {
  const entries: Entry[] = [];
  for (const commit of commits) {
    if (!commit.breaking && !config.include.includes(commit.kind)) continue;
    entries.push({
      id: `e${entries.length + 1}`,
      section: commit.breaking ? "breaking" : commit.kind,
      scope: commit.scope,
      description: commit.description,
      note: commit.breakingNote,
      refs: commit.refs,
      hash: commit.hash,
      author: commit.author,
    });
  }
  return entries;
}

export interface Title {
  /** `1.3.0` or `Unreleased`. */
  readonly text: string;
  /** Present for a dated release heading. */
  readonly date: string | undefined;
  /** The version the commits imply, when there is a base to measure from. */
  readonly suggested: string | undefined;
}

/** A tagged end names its release; an untagged one is headed with the suggested version or "Unreleased". */
export function titleOf(range: Range, bump: Bump, config: Configuration, today: string): Title {
  const base: Semver | undefined = range.base;
  const suggested = base && bump !== "none" ? nextVersion(base, bump) : undefined;
  if (range.toTag) return { text: range.toTag.version.text, date: range.endDate, suggested };
  if (config.heading === "version" && suggested) return { text: suggested, date: today, suggested };
  return { text: "Unreleased", date: undefined, suggested };
}

export const headingLine = (title: Title, config: Configuration) =>
  `## ${title.text}${title.date && config.showDate ? ` - ${title.date}` : ""}`;

function refText(refs: readonly number[], config: Configuration): string {
  const one = (n: number) =>
    config.repoUrl === "" ? `#${n}` : `[#${n}](${config.repoUrl}/issues/${n})`;
  return refs.length === 0 ? "" : ` (${refs.map(one).join(", ")})`;
}

function line(entry: Entry, text: string, config: Configuration): string {
  const scope = config.showScopes && entry.scope !== "" ? `**${entry.scope}:** ` : "";
  const hash = config.showHashes ? ` (\`${entry.hash.slice(0, 7)}\`)` : "";
  const author = config.showAuthors && entry.author !== "" ? ` - ${entry.author}` : "";
  const note = entry.note === "" ? "" : `\n  - ${entry.note}`;
  return `- ${scope}${text}${refText(entry.refs, config)}${hash}${author}${note}`;
}

/** The release notes as markdown: heading, optional highlights, then one list per section. */
export function render(
  entries: readonly Entry[],
  title: Title,
  polish: Polish | undefined,
  config: Configuration,
): string {
  const out = [headingLine(title, config)];
  if (polish && polish.highlights !== "") out.push(polish.highlights);
  for (const section of ORDER) {
    const mine = entries.filter((entry) => entry.section === section);
    if (mine.length === 0) continue;
    out.push(
      `### ${HEADINGS[section]}`,
      mine
        .map((entry) => line(entry, polish?.texts.get(entry.id) ?? entry.description, config))
        .join("\n"),
    );
  }
  if (entries.length === 0) out.push("_No notable changes._");
  return out.join("\n\n");
}

/** "2 breaking, 3 features, 1 fix": what the range holds, over every commit. */
export function countsLine(commits: readonly Commit[]): string {
  const count = (kind: Kind) => commits.filter((c) => !c.breaking && c.kind === kind).length;
  const parts: [number, string][] = [
    [commits.filter((c) => c.breaking).length, "breaking"],
    [count("feat"), "feat"],
    [count("fix"), "fix"],
    [count("perf"), "perf"],
    [count("docs"), "docs"],
    [
      commits.filter((c) => !c.breaking && !["feat", "fix", "perf", "docs"].includes(c.kind))
        .length,
      "other",
    ],
  ];
  const shown = parts.filter(([n]) => n > 0).map(([n, name]) => `${n} ${name}`);
  return shown.length === 0 ? "no commits" : shown.join(", ");
}
