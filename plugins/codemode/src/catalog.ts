import { typeText, type Schema } from "./schema.ts";

export interface ToolEntry {
  readonly name: string;
  readonly description: string;
  readonly schema: Schema | undefined;
}
const IDENT = /^[A-Za-z_$][\w$]*$/u;
export const pathOf = (name: string): string =>
  IDENT.test(name) ? `tools.${name}` : `tools[${JSON.stringify(name)}]`;
const firstSentence = (text: string, max: number): string => {
  const flat = text.replace(/\s+/gu, " ").trim();
  const end = flat.search(/[.!?](\s|$)/u);
  const sentence = end > 0 ? flat.slice(0, end + 1) : flat;
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence;
};
/** A call's TypeScript signature. Results are not described by any schema the host has, so they are unknown. */
export const signature = (entry: ToolEntry, docs = false): string =>
  `${pathOf(entry.name)}(input: ${typeText(entry.schema ?? {}, docs)}): Promise<unknown>`;
const tokens = (text: string): number => Math.ceil(text.length / 4);
/** The group a tool belongs to: the part of its name before `__`, or the core tools. */
const groupOf = (name: string): string =>
  name.includes("__") ? name.slice(0, name.indexOf("__")) : "core";

/**
 * The catalog the model reads: every group is named, and complete signatures are taken round-robin
 * across groups until the token budget is spent, so one large group cannot hide the others. The rest
 * are listed by name with a one-line summary; `partial` says search is needed for their signatures.
 */
export function inlineCatalog(
  entries: readonly ToolEntry[],
  budgetTokens: number,
): { text: string; partial: boolean } {
  const groups = new Map<string, ToolEntry[]>();
  for (const entry of entries)
    groups.set(groupOf(entry.name), [...(groups.get(groupOf(entry.name)) ?? []), entry]);
  const full = new Set<string>();
  let used = 0;
  for (let round = 0, progressed = true; progressed; round++) {
    progressed = false;
    for (const list of groups.values()) {
      const entry = list[round];
      if (!entry) continue;
      progressed = true;
      const line = `${signature(entry)} // ${firstSentence(entry.description, 90)}`;
      if (used + tokens(line) > budgetTokens) return render(groups, full, entries.length);
      used += tokens(line) + 1;
      full.add(entry.name);
    }
  }
  return render(groups, full, entries.length);
}
function render(
  groups: Map<string, ToolEntry[]>,
  full: Set<string>,
  total: number,
): { text: string; partial: boolean } {
  const lines: string[] = [];
  for (const [group, list] of groups) {
    lines.push(`// ${group} (${list.length})`);
    for (const entry of list)
      if (full.has(entry.name))
        lines.push(`${signature(entry)} // ${firstSentence(entry.description, 90)}`);
    const rest = list.filter((entry) => !full.has(entry.name));
    if (rest.length) lines.push(`// also: ${rest.map((entry) => entry.name).join(", ")}`);
  }
  return { text: lines.join("\n"), partial: full.size < total };
}

export interface SearchHit {
  readonly path: string;
  readonly description: string;
  readonly signature: string;
}
/** Exact name, then group browse, then word matches in name and description; stable order, paged. */
export function search(
  entries: readonly ToolEntry[],
  query: string,
  limit: number,
  offset: number,
): { total: number; results: SearchHit[] } {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9_]+/u)
    .filter(Boolean);
  const exact = query.replace(/^tools\.?/u, "").replace(/^\[?["']|["']\]?$/gu, "");
  const scored = entries.map((entry, index) => {
    const name = entry.name.toLowerCase();
    const text = `${name} ${entry.description.toLowerCase()}`;
    let score = 0;
    if (entry.name === exact) score += 1000;
    if (words.length === 0) score += 1;
    else
      for (const word of words)
        score +=
          (name === word ? 50 : name.includes(word) ? 10 : 0) +
          (text.includes(word) ? 1 : 0) +
          (groupOf(entry.name) === word ? 20 : 0);
    return { entry, score, index };
  });
  const hits = scored
    .filter((item) => item.score > 0)
    .toSorted((a, b) => b.score - a.score || a.index - b.index);
  return {
    total: hits.length,
    results: hits.slice(offset, offset + limit).map(({ entry }) => ({
      path: pathOf(entry.name),
      description: firstSentence(entry.description, 240),
      signature: signature(entry, true),
    })),
  };
}
