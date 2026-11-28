/** What a researcher says when it was given no way to search or read the web. */
export const NO_WEB = "NO_WEB_TOOLS";

export interface RawSource {
  readonly url: string;
  readonly title: string;
  readonly quote: string;
}
export interface Finding {
  /** The researcher's answer; its `[n]` citations number its own `sources`, from 1. */
  readonly answer: string;
  readonly sources: readonly RawSource[];
}

/** The first complete JSON object (or array) in the text; fences and chatter around it are ignored. */
export function extractJson(text: string, only?: "object"): unknown {
  const starts = [...text.matchAll(only ? /\{/gu : /[[{]/gu)].map((match) => match.index);
  for (const start of starts) {
    const open = text[start];
    const close = open === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    for (let at = start; at < text.length; at++) {
      const char = text[at];
      if (inString) {
        if (char === "\\") at++;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === open) depth++;
      else if (char === close && --depth === 0) {
        try {
          return JSON.parse(text.slice(start, at + 1));
        } catch {
          break;
        }
      }
    }
  }
  return undefined;
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown, size: number) =>
  typeof value === "string" ? value.trim().slice(0, size) : "";

/** The sub-questions a planner proposed: a JSON list (or `{questions}`), else numbered or bulleted lines. */
export function parsePlan(text: string, max: number, known: readonly string[] = []): string[] {
  const json = extractJson(text);
  const listed = Array.isArray(json)
    ? json
    : record(json) && Array.isArray(json["questions"])
      ? json["questions"]
      : undefined;
  const raw: string[] = listed
    ? listed.map((item) => str(record(item) ? item["question"] : item, 300))
    : text.split("\n").flatMap((line) => {
        const match = /^\s*(?:\d+[.)]|[-*•])\s+(.+)$/u.exec(line);
        return match?.[1] ? [str(match[1].replace(/\*\*/gu, ""), 300)] : [];
      });
  const seen = new Set(known.map((question) => question.toLowerCase()));
  const out: string[] = [];
  for (const question of raw) {
    const key = question.toLowerCase();
    if (question === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(question);
    if (out.length === max) break;
  }
  return out;
}

const URL_IN_TEXT = /https?:\/\/[^\s)\]>"']+/gu;

/** A researcher's reply as an answer and its sources; free text still yields the links it holds. */
export function parseFinding(text: string): Finding {
  const json = extractJson(text, "object");
  if (record(json) && typeof json["answer"] === "string") {
    const sources = (Array.isArray(json["sources"]) ? json["sources"] : []).flatMap(
      (item): RawSource[] =>
        record(item) && str(item["url"], 2048) !== ""
          ? [
              {
                url: str(item["url"], 2048),
                title: str(item["title"], 200),
                quote: str(item["quote"], 240),
              },
            ]
          : [],
    );
    return { answer: json["answer"].trim(), sources };
  }
  const urls = [
    ...new Set((text.match(URL_IN_TEXT) ?? []).map((url) => url.replace(/[.,;:]+$/u, ""))),
  ];
  return {
    answer: text.trim(),
    sources: urls.map((url) => ({ url, title: "", quote: "" })),
  };
}
