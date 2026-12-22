import { failureOf } from "../failure.ts";
import { inWorkspace, type Parsed, type Status, type TestCase } from "../model.ts";
import type { ParseInput } from "./types.ts";

const INDENT = 4;

const unquote = (value: string): string => {
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    return value.slice(1, -1).replaceAll("''", "'");
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return String(JSON.parse(value));
    } catch {
      return value.slice(1, -1);
    }
  }
  return value;
};

/** The `key: value` pairs of one test's diagnostics block; block scalars and nested maps are kept as text. */
function yamlOf(block: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const base = block.find((line) => line.trim() !== "")?.search(/\S/u) ?? 0;
  for (let at = 0; at < block.length; at++) {
    const line = block[at] as string;
    const key = /^(\w+):(?: (.*))?$/u.exec(line.slice(base));
    if (!key || line.search(/\S/u) !== base) continue;
    const value = key[2] ?? "";
    if (value !== "" && !/^[|>][+-]?$/u.test(value)) {
      out[key[1] as string] = unquote(value);
      continue;
    }
    const body: string[] = [];
    while (
      at + 1 < block.length &&
      ((block[at + 1] as string).search(/\S/u) > base || (block[at + 1] as string).trim() === "")
    ) {
      body.push((block[++at] as string).slice(base + 2));
    }
    out[key[1] as string] = body.join("\n").trimEnd();
  }
  return out;
}

/** node:test's TAP report: `# Subtest:` lines name the nesting, each result carries a diagnostics block. */
export function parseTap({ root, stdout }: ParseInput): Parsed {
  const lines = stdout.split("\n");
  const names: string[] = [];
  const tests: TestCase[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] as string;
    const sub = /^(\s*)# Subtest: (.*)$/u.exec(line);
    if (sub) {
      const depth = (sub[1] ?? "").length / INDENT;
      names.length = depth;
      names[depth] = sub[2] ?? "";
      continue;
    }
    const result = /^(\s*)(not )?ok \d+ - (.*?)(?: # (SKIP|TODO)\b.*)?$/u.exec(line);
    if (!result) continue;
    const depth = (result[1] ?? "").length / INDENT;
    const block: string[] = [];
    if ((lines[at + 1] ?? "").trim() === "---") {
      for (at += 2; at < lines.length && (lines[at] as string).trim() !== "..."; at++)
        block.push(lines[at] as string);
    }
    const info = yamlOf(block);
    const failed = result[2] !== undefined;
    // A suite's own line only matters when the suite itself broke (a hook), not for its tests' failures.
    if (info["type"] === "suite" && (!failed || info["failureType"] === "subtestsFailed")) continue;
    // With several files, one that matched no test shows up as a passing test named after the file.
    if (!failed && depth === 0 && /\.[cm]?[jt]sx?$/u.test(result[3] ?? "")) continue;
    const status: Status = failed ? "failed" : result[4] === "SKIP" ? "skipped" : "passed";
    const location = /^(.*):(\d+):\d+$/u.exec(info["location"] ?? "");
    const file = inWorkspace(root, location?.[1] ?? "") ?? "";
    const name = result[3] ?? "";
    tests.push({
      id: name,
      file,
      suite: names.slice(0, depth),
      name,
      status,
      durationMs: info["duration_ms"] === undefined ? undefined : Number(info["duration_ms"]),
      failure: failed
        ? failureOf(
            root,
            info["error"] || name,
            {
              expected: info["expected"],
              actual: info["actual"],
              ...(file !== "" && location ? { file, line: Number(location[2]) } : {}),
            },
            info["stack"],
          )
        : undefined,
    });
  }
  // Only a failing test names its file; the others share it with their top-level suite.
  const fileOf = new Map<string, string>();
  for (const test of tests) if (test.file !== "") fileOf.set(test.suite[0] ?? test.name, test.file);
  return {
    tests: tests.map((test) =>
      test.file === "" ? { ...test, file: fileOf.get(test.suite[0] ?? test.name) ?? "" } : test,
    ),
    errors: [],
  };
}
