import { readFileSync, statSync } from "node:fs";
import { extname, relative } from "node:path";
import { FAMILIES, globFilter, MAX_FILES, walk } from "./ast-search.ts";
import type { Limits } from "./limits.ts";
import { symbolsOf } from "./outline.ts";
import { hasTypescript, withSource } from "./ts-client.ts";
import { scanSymbols, SCANNED, type Symbol } from "./scan.ts";
import { BUDGET, size } from "./shape.ts";

/** What a question needs from the host: the fast model's answer to a prompt. */
export interface AskHost {
  ask(prompt: string, maxOutputTokens: number, ms: number): Promise<string>;
}

/** The result card: a table of places, best first. */
export type AskResult = {
  type: "ask";
  summary: string;
  count: number;
  truncated: boolean;
  columns: string[];
  rows: string[][];
};

interface Candidate {
  path: string;
  line: number;
  endLine: number;
  stage: "path" | "content" | "symbol";
  /** What the model sees: the matching line or declaration. */
  text: string;
  score: number;
}

const MAX_KEYWORDS = 8;
const MAX_ANSWERS = 10;
const LINES_PER_FILE = 3;
const KEYWORD_MS = 15000;
const RANK_MS = 30000;
const PROMPT_LINE = 140;
const STOP = new Set(
  "the and for with that this where what which how does are was were from into have has not you your can why when who our its code file files function used use".split(
    " ",
  ),
);
// Names a workspace keeps its secrets under; never read, never listed.
const PRIVATE = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "id_rsa*",
  "id_ed25519*",
  ".ssh",
  ".aws",
  ".gnupg",
  ".npmrc",
  ".netrc",
  ".envrc",
  ".git-credentials",
  ".pypirc",
  ".kube/",
  ".azure/",
  ".config/gcloud/",
  ".docker/config.json",
  "*.tfstate*",
];
const SOURCE = new Map<string, string>();
for (const family of Object.values(FAMILIES))
  for (const extension of family.extensions) SOURCE.set(extension, family.name);
for (const [language, extensions] of Object.entries(SCANNED))
  for (const extension of extensions) SOURCE.set(extension, language);

const words = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .split(/[^A-Za-z0-9]+/u)
    .filter(Boolean)
    .map((part) => part.toLowerCase());
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Keywords by the question's own words, used when the model is not asked or does not answer. */
function plainKeywords(question: string): string[] {
  return [...new Set(words(question).filter((word) => word.length >= 3 && !STOP.has(word)))].slice(
    0,
    MAX_KEYWORDS,
  );
}

/** The first JSON array in a model's answer, or undefined. */
function jsonArray(answer: string): unknown[] | undefined {
  const start = answer.indexOf("[");
  const end = answer.lastIndexOf("]");
  if (start < 0 || end < start) return undefined;
  try {
    const parsed: unknown = JSON.parse(answer.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Root `.gitignore` patterns (no negation, no nested files), as a path filter. */
function ignored(workspace: string): (path: string) => boolean {
  let lines: string[] = [];
  try {
    lines = readFileSync(`${workspace}/.gitignore`, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#") && !line.startsWith("!"));
  } catch {
    // No ignore file.
  }
  return globFilter([...lines.map((line) => line.replace(/^\//u, "")), ...PRIVATE]);
}

function declarations(path: string, text: string, typescript: boolean) {
  const language = SOURCE.get(extname(path).toLowerCase());
  if (language === undefined) return [];
  if (language === "typescript" || language === "javascript")
    return typescript ? withSource(path, text, symbolsOf) : [];
  return scanSymbols(language, text);
}

const matchesSymbol = (symbol: Symbol, keywords: readonly string[]): number => {
  const parts = words(symbol.name);
  return keywords.filter((word) =>
    parts.some(
      (part) =>
        part === word ||
        (part.length >= 4 && word.length >= 4 && (part.startsWith(word) || word.startsWith(part))),
    ),
  ).length;
};

/**
 * Answers "where is …?" in three steps. The question's keywords come from the fast model (or its
 * own words); candidates are gathered from file names, then whole-word content matches, then
 * declarations whose name parts match; the fast model then ranks them. Every step stays inside the
 * workspace, skips ignored and private files, and stops at its byte, candidate, time or model-call
 * budget, saying so.
 */
export async function workspaceAsk(
  workspace: string,
  question: string,
  host: AskHost,
  limits: Limits,
  signal: AbortSignal,
): Promise<AskResult> {
  const deadline = Date.now() + limits.askBudgetSeconds * 1000;
  const left = () => Math.max(1, deadline - Date.now());
  const notes: string[] = [];
  let calls = 0;
  const model = async (prompt: string, tokens: number, ms: number) => {
    calls++;
    return host.ask(prompt, tokens, Math.min(ms, left()));
  };

  let keywords = plainKeywords(question);
  if (limits.askModelCalls >= 2) {
    try {
      const found = jsonArray(
        await model(
          `List up to ${String(MAX_KEYWORDS)} lowercase single-word keywords (identifier words likely to occur in source code) that locate the answer to this question about a codebase. Answer with a JSON array of strings only.\nQuestion: ${question}`,
          120,
          KEYWORD_MS,
        ),
      )
        ?.filter((word): word is string => typeof word === "string")
        .flatMap(words)
        .filter((word) => word.length >= 2);
      if (found && found.length > 0) keywords = [...new Set(found)].slice(0, MAX_KEYWORDS);
    } catch {
      notes.push("keyword model unavailable; used the question's own words");
    }
  } else notes.push("model-call budget: keywords taken from the question's own words");
  if (keywords.length === 0) throw new Error("No searchable words in the question");

  const isIgnored = ignored(workspace);
  // Without the native compiler, TypeScript and JavaScript declarations are not read; the other stages still work.
  const typescript = hasTypescript();
  const files = [...walk(workspace, { files: MAX_FILES })]
    .map((full) => ({ full, path: relative(workspace, full).split("\\").join("/") }))
    .filter((file) => !isIgnored(file.path));
  // Stage (a): names.
  const found = new Map<string, Candidate[]>();
  const pathScore = new Map<string, number>();
  for (const { path } of files) {
    const lower = path.toLowerCase();
    const hits = keywords.filter((word) => lower.includes(word)).length;
    if (hits > 0) {
      pathScore.set(path, hits);
      found.set(path, [{ path, line: 1, endLine: 1, stage: "path", text: path, score: hits * 3 }]);
    }
  }
  // Stages (b) and (c): file text, files named by the question first, then source, then the rest.
  const order = files.toSorted(
    (a, b) =>
      (pathScore.get(b.path) ?? 0) - (pathScore.get(a.path) ?? 0) ||
      Number(SOURCE.has(extname(b.path).toLowerCase())) -
        Number(SOURCE.has(extname(a.path).toLowerCase())),
  );
  const patterns = keywords.map((word) => new RegExp(`\\b${escape(word)}\\b`, "iu"));
  let bytes = 0;
  let read = 0;
  let stopped: string | undefined;
  for (const { full, path } of order) {
    if (signal.aborted) throw new Error("Cancelled");
    if (Date.now() >= deadline) {
      stopped = "time budget";
      break;
    }
    let length: number;
    try {
      length = statSync(full).size;
    } catch {
      continue;
    }
    if (length > limits.maxFileBytes) continue;
    if (bytes + length > limits.askMaxBytes) {
      stopped = "byte budget";
      break;
    }
    const text = readFileSync(full, "utf8");
    bytes += length;
    read++;
    if (text.includes("\u0000")) continue;
    const rows = text.split("\n");
    const here = found.get(path) ?? [];
    const lines = rows
      .map((row, at) => ({ row, at, hits: patterns.filter((p) => p.test(row)).length }))
      .filter((line) => line.hits > 0)
      .toSorted((a, b) => b.hits - a.hits || a.at - b.at)
      .slice(0, LINES_PER_FILE);
    for (const { row, at, hits } of lines)
      here.push({
        path,
        line: at + 1,
        endLine: at + 1,
        stage: "content",
        text: row.trim(),
        score: hits * 2,
      });
    let symbols: Symbol[] = [];
    try {
      symbols = declarations(path, text, typescript);
    } catch {
      // An unreadable declaration table leaves the file to the other stages.
    }
    for (const symbol of symbols
      .map((item) => ({ item, hits: matchesSymbol(item, keywords) }))
      .filter((entry) => entry.hits > 0)
      .toSorted((a, b) => b.hits - a.hits || a.item.line - b.item.line)
      .slice(0, LINES_PER_FILE))
      here.push({
        path,
        line: symbol.item.line,
        endLine: symbol.item.line,
        stage: "symbol",
        text: symbol.item.signature,
        score: symbol.hits * 3,
      });
    if (here.length > 0) found.set(path, here);
  }
  if (stopped) notes.push(`stopped at the ${stopped} after reading ${String(read)} files`);

  const all = [...found.values()].flat().toSorted((a, b) => b.score - a.score);
  if (all.length > limits.askMaxCandidates)
    notes.push(
      `kept the best ${String(limits.askMaxCandidates)} of ${String(all.length)} candidates`,
    );
  const candidates = all.slice(0, limits.askMaxCandidates);

  // Rank: the fast model judges, the order of the scores stands in when it cannot.
  let ranked: { candidate: Candidate; why: string }[] = candidates
    .slice(0, MAX_ANSWERS)
    .map((candidate) => ({ candidate, why: `${candidate.stage} match` }));
  if (candidates.length > 0 && signal.aborted) throw new Error("Cancelled");
  if (candidates.length > 0 && calls < limits.askModelCalls && Date.now() < deadline) {
    const listing = candidates
      .map(
        (c, at) =>
          `${String(at + 1)}. ${c.path}:${String(c.line)} [${c.stage}] ${c.text.slice(0, PROMPT_LINE)}`,
      )
      .join("\n");
    try {
      const picked = jsonArray(
        await model(
          `Question about a codebase: ${question}\nCandidates:\n${listing}\nPick the candidates that best answer the question, best first, at most ${String(MAX_ANSWERS)}. Answer with a JSON array of {"n": candidate number, "why": reason in under 12 words} only.`,
          600,
          RANK_MS,
        ),
      );
      const chosen: typeof ranked = [];
      for (const item of picked ?? []) {
        const n = (item as { n?: unknown } | null)?.n;
        const why = (item as { why?: unknown } | null)?.why;
        const candidate = typeof n === "number" ? candidates[n - 1] : undefined;
        if (candidate && !chosen.some((entry) => entry.candidate === candidate))
          chosen.push({ candidate, why: typeof why === "string" ? why.slice(0, 160) : "" });
      }
      if (chosen.length > 0) ranked = chosen.slice(0, MAX_ANSWERS);
      else notes.push("ranking model gave no usable answer; ordered by match score");
    } catch {
      notes.push("ranking model unavailable; ordered by match score");
    }
  } else if (candidates.length > 0)
    notes.push(
      calls >= limits.askModelCalls
        ? "model-call budget reached; ordered by match score"
        : "time budget reached before ranking; ordered by match score",
    );

  const rows = ranked.map(({ candidate, why }) => [
    candidate.line === candidate.endLine
      ? `${candidate.path}:${String(candidate.line)}`
      : `${candidate.path}:${String(candidate.line)}-${String(candidate.endLine)}`,
    why,
  ]);
  while (rows.length > 0 && size(rows) > BUDGET) rows.pop();
  const note = notes.length > 0 ? ` (${notes.join("; ")})` : "";
  return {
    type: "ask",
    summary: (rows.length === 0
      ? `No candidates for: ${keywords.join(", ")}${note}`
      : `${String(rows.length)} likely place${rows.length === 1 ? "" : "s"}, best first${note}`
    ).slice(0, 512),
    count: rows.length,
    truncated: stopped !== undefined || all.length > candidates.length,
    columns: ["span", "why"],
    rows,
  };
}
