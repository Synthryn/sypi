import type { Finding } from "./parse.ts";
import { rewriteCitations, SourceIndex, type Source } from "./sources.ts";

export type SubState = "queued" | "running" | "done" | "failed" | "skipped";
export interface Sub {
  readonly id: number;
  readonly round: number;
  readonly question: string;
  state: SubState;
  finding?: Finding;
  /** Why a sub-question has no finding. */
  note?: string;
}
export type Stop = "budget" | "cancelled" | "no-web" | "limit";

export interface Section {
  readonly question: string;
  /** The answer with citations numbered across the whole report. */
  readonly answer: string;
}
export interface Consolidated {
  readonly sections: readonly Section[];
  readonly sources: readonly Source[];
}

/**
 * Numbers the sources of every answered sub-question across the report, in sub-question order (so
 * the numbers never depend on which child finished first), merging the same page and dropping
 * citations to sources beyond `max`.
 */
export function consolidate(subs: readonly Sub[], max: number): Consolidated {
  const index = new SourceIndex(max);
  const sections: Section[] = [];
  for (const sub of subs) {
    if (sub.state !== "done" || !sub.finding) continue;
    const local = new Map<number, number | undefined>();
    sub.finding.sources.forEach((source, at) =>
      local.set(at + 1, index.add(source.url, source.title, source.quote)),
    );
    let answer = rewriteCitations(sub.finding.answer, (n) => local.get(n));
    // A free-text answer has no markers: it still says where it came from.
    if (!/\[\d/u.test(answer)) {
      const used = [...new Set([...local.values()].filter((n) => n !== undefined))].toSorted(
        (a, b) => a - b,
      );
      if (used.length > 0) answer = `${answer}\n\nSources: [${used.join(", ")}]`;
    }
    sections.push({ question: sub.question, answer });
  }
  return { sections, sources: index.list() };
}

const WHY: Readonly<Record<Stop, string>> = {
  budget: "the time budget ran out",
  cancelled: "the research was stopped",
  "no-web": "the researcher has no web search or fetch tool",
  limit: "the host's child limit was reached",
};

const escapeTitle = (title: string) => title.replace(/[[\]]/gu, "\\$&");

/** Strips citations a summary made to sources that do not exist. */
export const cleanSummary = (text: string, sources: number) =>
  rewriteCitations(text.trim(), (n) => (n >= 1 && n <= sources ? n : undefined));

export interface RenderInput {
  readonly question: string;
  readonly subs: readonly Sub[];
  readonly consolidated: Consolidated;
  readonly summary: string | undefined;
  readonly stop: Stop | undefined;
}

/** The report: summary, findings per sub-question with numbered citations, and the source list. */
export function render(input: RenderInput): string {
  const { question, subs, consolidated, summary, stop } = input;
  const answered = subs.filter((sub) => sub.state === "done").length;
  const unanswered = subs.filter((sub) => sub.state !== "done");
  const lines = [`# Research: ${question}`, ""];
  if (stop || unanswered.length > 0)
    lines.push(
      `> Partial: ${answered} of ${subs.length} sub-questions answered${stop ? ` (${WHY[stop]})` : ""}.`,
      "",
    );
  if (summary) lines.push("## Summary", "", summary, "");
  lines.push("## Findings", "");
  if (consolidated.sections.length === 0) lines.push("No sub-question was answered.", "");
  consolidated.sections.forEach((section, at) =>
    lines.push(`### ${at + 1}. ${section.question}`, "", section.answer, ""),
  );
  if (unanswered.length > 0)
    lines.push(
      "## Not answered",
      "",
      ...unanswered.map((sub) => `- ${sub.question}${sub.note ? ` (${sub.note})` : ""}`),
      "",
    );
  lines.push("## Sources", "");
  if (consolidated.sources.length === 0) lines.push("No sources were cited.");
  for (const source of consolidated.sources)
    lines.push(
      `${source.n}. [${escapeTitle(source.title || source.url)}](${source.url})${source.quote ? ` — “${source.quote}”` : ""}`,
    );
  return `${lines.join("\n")}\n`;
}

/** A file name for the report: the time and the question's first words. */
export function reportName(question: string, at: Date): string {
  const stamp = at
    .toISOString()
    .replace(/\.\d+Z$/u, "")
    .replace(/[-:]/gu, "")
    .replace("T", "-");
  const slug = question
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48)
    .replace(/-+$/u, "");
  return `${stamp}-${slug === "" ? "research" : slug}.md`;
}

/** The report cut to `size` characters: the source list is kept whole (up to half), the findings give way. */
export function fit(markdown: string, size: number): string {
  if (markdown.length <= size) return markdown;
  const at = markdown.lastIndexOf("\n## Sources");
  const tail = at < 0 ? "" : markdown.slice(at).slice(0, Math.floor(size / 2));
  const head = markdown.slice(0, at < 0 ? markdown.length : at);
  const keep = Math.max(200, size - tail.length - 40);
  return `${head.slice(0, keep).trimEnd()}\n[…cut]\n${tail}`;
}
