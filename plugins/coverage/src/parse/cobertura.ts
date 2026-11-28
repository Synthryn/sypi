import { Files, type FileCoverage } from "../model.ts";
import type { Resolver } from "../paths.ts";

const unescape = (value: string) =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

function attributes(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of source.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/gu))
    out[m[1] ?? ""] = unescape(m[2] ?? "");
  return out;
}

/** Cobertura XML: `<class filename>` holds `<line number hits>`, methods repeat the class's lines. */
export function parseCobertura(text: string, paths: Resolver): FileCoverage[] {
  const sources = [...text.matchAll(/<source>([^<]*)<\/source>/gu)].map((m) =>
    unescape(m[1] ?? "").trim(),
  );
  const files = new Files((name) =>
    paths.resolve(
      name,
      sources.filter((source) => source !== ""),
    ),
  );
  let current: ReturnType<Files["at"]> | undefined;
  const branches = new Map<ReturnType<Files["at"]>, Map<number, [number, number]>>();
  for (const m of text.matchAll(/<(\/?)(class|line)\b([^>]*?)(\/?)>/gu)) {
    const [, closing, tag, body = ""] = m;
    if (tag === "class") {
      if (closing === "/") current = undefined;
      else {
        const { filename } = attributes(body);
        current = filename === undefined ? undefined : files.at(filename);
      }
    } else if (current && closing === "") {
      const attrs = attributes(body);
      const at = Number(attrs["number"]);
      if (!Number.isInteger(at)) continue;
      current.peak(at, Math.max(0, Number(attrs["hits"]) || 0));
      const cond = /\((\d+)\/(\d+)\)/u.exec(attrs["condition-coverage"] ?? "");
      if (cond) {
        let perLine = branches.get(current);
        if (!perLine) branches.set(current, (perLine = new Map()));
        perLine.set(at, [Number(cond[1]), Number(cond[2])]);
      }
    }
  }
  for (const [acc, perLine] of branches)
    for (const [covered, total] of perLine.values()) {
      acc.branch.covered += covered;
      acc.branch.total += total;
    }
  return files.done();
}
