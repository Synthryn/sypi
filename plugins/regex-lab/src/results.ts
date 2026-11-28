import type { PluginHostJson } from "sypi/sdk/host";
import { syntaxError } from "./config.ts";
import { FLAG_MEANINGS, parse } from "./explain.ts";
import { plural, type Analysis } from "./lab.ts";
import { risks, type Risk } from "./risk.ts";

type Json = PluginHostJson;
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
/** A result must fit one host frame, escapes included. */
const FRAME_BUDGET = 48_000;

const riskList = (list: readonly Risk[]) =>
  list.slice(0, 8).map((risk) => ({
    level: risk.level,
    message: clip(risk.message, 200),
    at: risk.at,
  }));

/** What `regex.test` answers: the matches with their groups, the replace, the risks and the timing. */
export function testResult(
  analysis: Analysis,
  hasReplacement: boolean,
  original: string,
  notes: readonly string[],
): Json {
  const ok = analysis.error === "";
  const matches: Json[] = [];
  const out: Record<string, Json> = {
    type: "regex-test",
    ok,
    summary: clip(
      ok
        ? `${plural(analysis.matches.length, "match")}${analysis.truncated ? " or more" : ""} in ${analysis.elapsedMs} ms${analysis.risk.length > 0 ? `; ${analysis.risk.length} ReDoS warning${analysis.risk.length === 1 ? "" : "s"}` : ""}`
        : analysis.error,
      500,
    ),
    error: clip(analysis.error, 300),
    flags: analysis.flags,
    matchCount: analysis.matches.length,
    truncated: analysis.truncated,
    timedOut: analysis.timedOut,
    elapsedMs: analysis.elapsedMs,
    matches,
    replaced: "",
    changed: false,
    risk: riskList(analysis.risk),
    notes: notes.slice(0, 8).map((note) => clip(note, 300)),
  };
  if (hasReplacement && analysis.replaced !== undefined) {
    out["changed"] = analysis.replaced !== original;
    out["replaced"] = clip(analysis.replaced, 4000);
    if (analysis.replaced.length > 4000)
      (out["notes"] as string[]).push("The replaced text is cut at 4000 characters.");
  }
  for (const match of analysis.matches) {
    matches.push({
      index: match.index,
      length: match.length,
      text: clip(match.text, 200),
      groups: match.groups.slice(0, 10).map((group) => ({
        name: clip(group.name, 64),
        text: clip(group.text, 200),
        matched: group.matched,
      })),
    });
    if (Buffer.byteLength(JSON.stringify(out)) > FRAME_BUDGET) {
      matches.pop();
      out["truncated"] = true;
      break;
    }
  }
  return out;
}

/** What `regex.explain` answers: the flags, the groups and every token with its meaning. */
export function explainResult(pattern: string, flags: string): Json {
  const problem = syntaxError(pattern, flags);
  if (problem !== undefined)
    return {
      type: "regex-explain",
      ok: false,
      summary: clip(problem, 500),
      error: clip(problem, 300),
      flags: [],
      groups: [],
      parts: [],
      risk: [],
      truncated: false,
    };
  const parsed = parse(pattern, flags);
  const tokens = parsed.tokens.slice(0, 300);
  const found = riskList(risks(parsed.tokens));
  return {
    type: "regex-explain",
    ok: true,
    summary: `${plural(parsed.tokens.length, "token")}, ${plural(parsed.captures.length, "capture group")}${found.length > 0 ? `, ${found.length} ReDoS warning${found.length === 1 ? "" : "s"}` : ""}`,
    error: "",
    flags: flags.split("").map((flag) => ({ flag, meaning: FLAG_MEANINGS[flag] ?? "" })),
    groups: parsed.captures.slice(0, 64).map((name, at) => ({ index: at + 1, name: name ?? "" })),
    parts: tokens.map((token) => ({
      text: clip(token.text, 120),
      meaning: clip(token.meaning, 240),
      depth: Math.min(token.depth, 32),
    })),
    risk: found,
    truncated: parsed.tokens.length > tokens.length,
  };
}
