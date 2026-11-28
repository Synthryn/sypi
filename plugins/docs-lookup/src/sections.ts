import { splitCode } from "./code.ts";

/** One piece of documentation as found: a README, a types file, docstrings, a registry page. */
export interface Doc {
  readonly id: string;
  readonly label: string;
  /** markdown, ts, rust, python or go: how it is split and drawn. */
  readonly language: string;
  readonly text: string;
  /** Where it came from: a path or a URL. */
  readonly origin: string;
  /** Cut by a size cap. */
  readonly truncated: boolean;
}
export interface Section {
  /** `doc/slug`, unique among the package's sections. */
  readonly id: string;
  readonly title: string;
  readonly doc: Doc;
  readonly text: string;
}

export const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48) || "section";

const FENCE = /^\s{0,3}(```|~~~)/u;
const SETEXT = /^(=+|-+)\s*$/u;

/** Pieces of Markdown or reStructuredText at its headings (`#`, or a line underlined with = or -). */
export function splitMarkdown(text: string, overview: string): { title: string; text: string }[] {
  const out: { title: string; lines: string[] }[] = [{ title: overview, lines: [] }];
  const lines = text.split(/\r?\n/u);
  let fence = "";
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] as string;
    const marker = FENCE.exec(line)?.[1];
    if (marker !== undefined) {
      fence = fence === "" ? marker : fence === marker ? "" : fence;
      out.at(-1)?.lines.push(line);
      continue;
    }
    const atx = fence === "" ? /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/u.exec(line) : null;
    const next = lines[at + 1] ?? "";
    const under =
      fence === "" && line.trim() !== "" && !line.startsWith("-") && SETEXT.test(next)
        ? next.trim().length >= 3
        : false;
    if (atx) out.push({ title: atx[1] as string, lines: [] });
    else if (under) {
      out.push({ title: line.trim(), lines: [] });
      at++;
    } else out.at(-1)?.lines.push(line);
  }
  return out.map((piece) => ({ title: piece.title, text: piece.lines.join("\n").trim() }));
}

/** Every section of the docs, ids made unique. Sections with no text (a heading only) are kept when they have no child with text. */
export function sectionsOf(docs: readonly Doc[]): Section[] {
  const seen = new Map<string, number>();
  const out: Section[] = [];
  for (const doc of docs) {
    const pieces =
      doc.language === "markdown"
        ? splitMarkdown(doc.text, doc.label)
        : splitCode(doc.language, doc.text, doc.label);
    for (const piece of pieces) {
      if (piece.text === "" && piece.title === doc.label) continue;
      const base = `${doc.id}/${slug(piece.title)}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      out.push({ id: n === 1 ? base : `${base}-${n}`, title: piece.title, doc, text: piece.text });
    }
  }
  return out;
}

const words = (query: string) => [
  ...new Set(
    query
      .toLowerCase()
      .split(/[^\p{L}\p{N}_]+/gu)
      .filter((word) => word.length >= 2),
  ),
];
const occurrences = (haystack: string, word: string) => {
  let count = 0;
  for (let at = haystack.indexOf(word); at >= 0 && count < 5; at = haystack.indexOf(word, at + 1))
    count++;
  return count;
};

export interface Hit {
  readonly section: Section;
  readonly score: number;
  readonly snippet: string;
}

/** The text around the first match, on one line. */
function snippetAround(text: string, terms: readonly string[], length: number): string {
  const lower = text.toLowerCase();
  const found = terms.map((term) => lower.indexOf(term)).filter((at) => at >= 0);
  const at = found.length === 0 ? 0 : Math.min(...found);
  const start = Math.max(0, at - Math.floor(length / 4));
  const body = text
    .slice(start, start + length)
    .replace(/\s+/gu, " ")
    .trim();
  return `${start > 0 ? "…" : ""}${body}${start + length < text.length ? "…" : ""}`;
}

/** Sections ranked by how well they answer `query`: the title counts most, then every word appearing, then how often. */
export function search(sections: readonly Section[], query: string, snippet: number): Hit[] {
  const terms = words(query);
  if (terms.length === 0) return [];
  const phrase = query.trim().toLowerCase();
  return sections
    .map((section): Hit => {
      const title = section.title.toLowerCase();
      const body = section.text.toLowerCase();
      let score = 0;
      let present = 0;
      for (const term of terms) {
        const inTitle = title.includes(term);
        const inBody = occurrences(body, term);
        score += (inTitle ? 8 : 0) + inBody;
        if (inTitle || inBody > 0) present++;
      }
      if (present === terms.length) score += 10;
      if (terms.length > 1 && (title.includes(phrase) || body.includes(phrase))) score += 6;
      if (present === 0) score = 0;
      return {
        section,
        score,
        snippet: snippetAround(section.text === "" ? section.title : section.text, terms, snippet),
      };
    })
    .filter((hit) => hit.score > 0)
    .toSorted((a, b) => b.score - a.score || a.section.id.localeCompare(b.section.id));
}

/** The section a name points at: its id, its title, or a unique piece of either. */
export function pick(
  sections: readonly Section[],
  name: string,
): { found: Section } | { candidates: Section[] } {
  const wanted = name.trim().toLowerCase();
  const exact =
    sections.find((s) => s.id === wanted) ?? sections.find((s) => s.title.toLowerCase() === wanted);
  if (exact) return { found: exact };
  const near = sections.filter(
    (s) =>
      s.id.includes(wanted) ||
      s.title.toLowerCase().includes(wanted) ||
      s.id.includes(slug(wanted)),
  );
  return near.length === 1 ? { found: near[0] as Section } : { candidates: near };
}
