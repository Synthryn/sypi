import { failureOf } from "../failure.ts";
import { inWorkspace, stripAnsi, type Parsed, type Status, type TestCase } from "../model.ts";
import type { ParseInput } from "./types.ts";
import { clip } from "sypi/sdk/host";

interface Assertion {
  ancestorTitles?: string[];
  fullName?: string;
  title?: string;
  status?: string;
  duration?: number | null;
  failureMessages?: string[];
}
interface FileResult {
  name?: string;
  status?: string;
  message?: string;
  assertionResults?: Assertion[];
}

const STATUS: Record<string, Status> = {
  passed: "passed",
  failed: "failed",
  pending: "skipped",
  skipped: "skipped",
  todo: "skipped",
  disabled: "skipped",
};

/** The JSON report of vitest (`--reporter=json`) and jest (`--json`), which share their shape. */
export function parseJest({ root, report }: ParseInput): Parsed {
  let results: FileResult[];
  try {
    results = (JSON.parse(report) as { testResults?: FileResult[] }).testResults ?? [];
  } catch {
    return { tests: [], errors: [] };
  }
  const tests: TestCase[] = [];
  const errors: string[] = [];
  for (const result of results) {
    const file = inWorkspace(root, result.name ?? "") ?? result.name ?? "";
    const assertions = result.assertionResults ?? [];
    if (assertions.length === 0 && result.status === "failed")
      // The file never ran its tests: it failed to load.
      errors.push(
        `${file}: ${clip(
          stripAnsi(result.message ?? "")
            .trim()
            .split("\n")[0] ?? "failed to run",
          300,
        )}`,
      );
    for (const item of assertions) {
      const status = STATUS[item.status ?? ""] ?? "skipped";
      const text = stripAnsi((item.failureMessages ?? []).join("\n"));
      const name = item.title ?? item.fullName ?? "";
      tests.push({
        id: item.fullName ?? [...(item.ancestorTitles ?? []), name].join(" "),
        file,
        suite: item.ancestorTitles ?? [],
        name,
        status,
        durationMs: typeof item.duration === "number" ? item.duration : undefined,
        failure: status === "failed" ? failureOf(root, text) : undefined,
      });
    }
  }
  return { tests, errors };
}
