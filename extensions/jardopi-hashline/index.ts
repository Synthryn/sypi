/**
 * jardopi-hashline — the ONE edit tool (PLAN ext #4, D1).
 *
 * Content-hash-anchored edits: every line has a stable 8-hex anchor
 * (sha256 of the line, trailing whitespace ignored). The agent addresses
 * edits by anchor hash or exact line text — no brittle whole-string match,
 * no line-number drift. On a miss the tool returns the nearest candidate
 * anchors instead of failing blind, and every edit returns fresh anchors
 * for the touched region so follow-up edits need no re-read.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function lineHash(line: string): string {
  return createHash("sha256").update(line.trimEnd()).digest("hex").slice(0, 8);
}

interface AnchorMatch {
  index: number;
}

interface AnchorMiss {
  error: string;
}

function isHexAnchor(anchor: string): boolean {
  return /^[0-9a-f]{8}$/.test(anchor);
}

function trigrams(value: string): Set<string> {
  const grams = new Set<string>();
  const normalized = value.trim();
  for (let i = 0; i + 3 <= normalized.length; i += 1) grams.add(normalized.slice(i, i + 3));
  return grams;
}

function nearestAnchors(lines: readonly string[], anchor: string): string {
  if (isHexAnchor(anchor)) {
    return "anchor hash not found — file changed since it was computed. Run op:anchors to refresh.";
  }
  const wanted = trigrams(anchor);
  const scored = lines
    .map((line, index) => {
      let score = 0;
      for (const gram of trigrams(line)) if (wanted.has(gram)) score += 1;
      return { index, line, score };
    })
    .filter((entry) => entry.score > 0)
    .toSorted((a, b) => b.score - a.score)
    .slice(0, 5);
  if (scored.length === 0) return "no similar lines found. Run op:anchors to list the file.";
  const listing = scored
    .map((entry) => `${lineHash(entry.line)}  L${entry.index + 1}  ${entry.line.trimEnd()}`)
    .join("\n");
  return `nearest candidates:\n${listing}`;
}

function findAnchor(
  lines: readonly string[],
  anchor: string,
  occurrence: number | undefined,
): AnchorMatch | AnchorMiss {
  const target = anchor.trimEnd();
  const matches: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (lineHash(line) === anchor || line.trimEnd() === target) matches.push(i);
  }
  if (matches.length === 0) {
    return { error: `anchor not found: "${anchor}". ${nearestAnchors(lines, anchor)}` };
  }
  if (matches.length > 1 && occurrence === undefined) {
    return {
      error:
        `anchor is ambiguous: ${matches.length} matching lines ` +
        `(${matches.map((i) => `L${i + 1}`).join(", ")}). Pass occurrence: 1-${matches.length}.`,
    };
  }
  const pick = matches[(occurrence ?? 1) - 1];
  if (pick === undefined) {
    return { error: `occurrence ${occurrence ?? 1} out of range (${matches.length} matches).` };
  }
  return { index: pick };
}

function anchorListing(lines: readonly string[], from: number, to: number): string {
  const start = Math.max(0, from);
  const end = Math.min(lines.length - 1, to);
  const rows: string[] = [];
  for (let i = start; i <= end; i += 1) {
    rows.push(`${lineHash(lines[i] ?? "")}  L${i + 1}  ${(lines[i] ?? "").trimEnd()}`);
  }
  return rows.join("\n");
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("anchors"),
      Type.Literal("replace"),
      Type.Literal("insert"),
      Type.Literal("delete"),
    ],
    { description: "anchors: list line anchors · replace/insert/delete: apply an edit" },
  ),
  path: Type.String({ description: "File path (absolute or relative to cwd)" }),
  anchor: Type.Optional(
    Type.String({
      description:
        "Target line: its 8-hex anchor hash or the exact line text. " +
        'insert also accepts "@start" / "@end".',
    }),
  ),
  endAnchor: Type.Optional(
    Type.String({ description: "End of a multi-line region (replace/delete), inclusive" }),
  ),
  text: Type.Optional(Type.String({ description: "New content (replace/insert)" })),
  occurrence: Type.Optional(
    Type.Number({ description: "1-based pick when the anchor matches several lines" }),
  ),
});

interface EditDetails {
  op: string;
  path: string;
  startLine: number;
  endLine: number;
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    name: "edit",
    label: "Hashline Edit",
    description:
      "Edit files via content-hash line anchors. op:anchors lists `hash L# text` for a file; " +
      "op:replace/insert/delete apply edits addressed by anchor hash or exact line text. " +
      "Edits return fresh anchors for the touched region — no re-read needed.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const path = isAbsolute(params.path) ? params.path : join(ctx.cwd, params.path);
      let raw: string;
      try {
        raw = readFileSync(path, "utf8");
      } catch {
        return fail(`cannot read ${path}`);
      }
      const hadTrailingNewline = raw.endsWith("\n");
      const lines = hadTrailingNewline ? raw.slice(0, -1).split("\n") : raw.split("\n");

      if (params.op === "anchors") {
        return {
          content: [{ type: "text", text: anchorListing(lines, 0, lines.length - 1) }],
          details: { op: "anchors", path, startLine: 1, endLine: lines.length } as EditDetails,
        };
      }

      if (params.anchor === undefined) return fail(`op:${params.op} requires an anchor`);
      if ((params.op === "replace" || params.op === "insert") && params.text === undefined) {
        return fail(`op:${params.op} requires text`);
      }

      // insert supports the @start/@end pseudo-anchors.
      let start: number;
      if (params.op === "insert" && params.anchor === "@start") {
        start = -1;
      } else if (params.op === "insert" && params.anchor === "@end") {
        start = lines.length - 1;
      } else {
        const found = findAnchor(lines, params.anchor, params.occurrence);
        if ("error" in found) return fail(found.error);
        start = found.index;
      }

      let end = start;
      if (params.endAnchor !== undefined && (params.op === "replace" || params.op === "delete")) {
        const found = findAnchor(lines, params.endAnchor, undefined);
        if ("error" in found) return fail(found.error);
        end = found.index;
        if (end < start) return fail(`endAnchor (L${end + 1}) is before anchor (L${start + 1})`);
      }

      const next = [...lines];
      const newLines = params.text !== undefined ? params.text.split("\n") : [];
      let summary: string;
      if (params.op === "replace") {
        next.splice(start, end - start + 1, ...newLines);
        summary = `replaced L${start + 1}-L${end + 1} with ${newLines.length} line(s)`;
      } else if (params.op === "insert") {
        next.splice(start + 1, 0, ...newLines);
        summary = `inserted ${newLines.length} line(s) after L${start + 1}`;
      } else {
        next.splice(start, end - start + 1);
        summary = `deleted L${start + 1}-L${end + 1}`;
      }

      writeFileSync(path, next.join("\n") + (hadTrailingNewline ? "\n" : ""));

      const touchedFrom = Math.max(0, start - 2);
      const touchedTo = Math.min(
        next.length - 1,
        (params.op === "delete" ? start : start + newLines.length) + 1,
      );
      const freshAnchors =
        next.length > 0 ? anchorListing(next, touchedFrom, touchedTo) : "(file is now empty)";
      return {
        content: [{ type: "text", text: `${summary}\n${freshAnchors}` }],
        details: {
          op: params.op,
          path,
          startLine: start + 1,
          endLine: end + 1,
        } as EditDetails,
      };
    },
  });
}
