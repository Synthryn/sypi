import { existsSync } from "node:fs";
import { join } from "node:path";
import { failureOf } from "../failure.ts";
import { type Parsed, type Status, type TestCase } from "../model.ts";
import type { ParseInput } from "./types.ts";
import { clip } from "@synthryn/sypi/sdk/host";

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const unescape = (text: string): string =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/giu, (whole, hex, dec, name) =>
    hex !== undefined
      ? String.fromCodePoint(parseInt(hex, 16))
      : dec !== undefined
        ? String.fromCodePoint(Number(dec))
        : (ENTITIES[name as string] ?? whole),
  );

const attributes = (tag: string): Record<string, string> =>
  Object.fromEntries(
    [...tag.matchAll(/([\w:-]+)="([^"]*)"/gu)].map((m) => [m[1] as string, unescape(m[2] ?? "")]),
  );

/** `tests.test_math.TestCalc` as the file it names (`tests/test_math.py`) and the classes after it. */
function split(root: string, classname: string): { file: string; suite: string[] } {
  const parts = classname.split(".").filter(Boolean);
  for (let n = parts.length; n > 0; n--) {
    const file = `${parts.slice(0, n).join("/")}.py`;
    if (existsSync(join(root, file))) return { file, suite: parts.slice(n) };
  }
  return { file: "", suite: parts };
}

/** pytest's `--junitxml` report. */
export function parsePytest({ root, report }: ParseInput): Parsed {
  const tests: TestCase[] = [];
  const errors: string[] = [];
  const cases = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/gu;
  for (const match of report.matchAll(cases)) {
    const own = attributes(match[1] ?? "");
    const inner = match[2] ?? "";
    const problem = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/u.exec(inner);
    const skipped = /<skipped\b/u.test(inner);
    const { file, suite } = split(root, own["classname"] ?? "");
    const name = own["name"] ?? "";
    // A collection error names the file as the test and has no class.
    if (problem?.[1] === "error" && (own["classname"] ?? "") === "") {
      errors.push(
        `${name}: ${clip((attributes(problem[2] ?? "")["message"] ?? "error").split("\n")[0] ?? "", 300)}`,
      );
      continue;
    }
    const status: Status = problem ? "failed" : skipped ? "skipped" : "passed";
    const text = problem
      ? `${attributes(problem[2] ?? "")["message"] ?? ""}\n${unescape(problem[3] ?? "")}`
      : "";
    // The traceback ends with `path:line: ErrorName`; its `E ` lines are pytest's own report.
    const at = /^([^\s:]+\.py):(\d+): /mu.exec(text.split("\n").toReversed().join("\n"));
    const reported = text
      .split("\n")
      .filter((line) => line.startsWith("E "))
      .map((line) => line.slice(1).trim())
      .join("\n");
    tests.push({
      id: [file, ...suite, name].filter(Boolean).join("::"),
      file,
      suite,
      name,
      status,
      durationMs: own["time"] === undefined ? undefined : Number(own["time"]) * 1000,
      failure: problem
        ? failureOf(root, reported === "" ? text : reported, {
            file: at?.[1] ?? file,
            line: at ? Number(at[2]) : 0,
          })
        : undefined,
    });
  }
  return { tests, errors };
}
