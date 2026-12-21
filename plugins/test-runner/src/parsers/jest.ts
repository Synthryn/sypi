import { failureOf } from "../failure.ts";
import { inWorkspace, stripAnsi, type Parsed, type Status, type TestCase } from "../model.ts";
import type { ParseInput } from "./types.ts";
import { clip } from "@synthryn/sypi/sdk/host";

interface Assertion {
  ancestorTitles?: string[] | undefined;
  fullName?: string | undefined;
  title?: string | undefined;
  status?: string | undefined;
  duration?: number | null | undefined;
  failureMessages?: string[] | undefined;
}
interface FileResult {
  name?: string | undefined;
  status?: string | undefined;
  message?: string | undefined;
  assertionResults?: Assertion[] | undefined;
}

const textField = (value: unknown, key: string) => {
  const field: unknown =
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
  return typeof field === "string" ? field : undefined;
};
const textList = (value: unknown, key: string): string[] | undefined => {
  const field: unknown =
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
  return Array.isArray(field) ? field.filter((entry) => typeof entry === "string") : undefined;
};
const assertionOf = (value: unknown): Assertion => {
  const duration: unknown =
    typeof value === "object" && value !== null ? Reflect.get(value, "duration") : undefined;
  return {
    ancestorTitles: textList(value, "ancestorTitles"),
    fullName: textField(value, "fullName"),
    title: textField(value, "title"),
    status: textField(value, "status"),
    duration: typeof duration === "number" || duration === null ? duration : undefined,
    failureMessages: textList(value, "failureMessages"),
  };
};
/** The report's file results with every field checked; a report that is not an object throws. */
function parseReport(report: string): FileResult[] {
  const parsed: unknown = JSON.parse(report);
  if (typeof parsed !== "object" || parsed === null) throw new Error("Not a report");
  const files: unknown = Reflect.get(parsed, "testResults");
  if (!Array.isArray(files)) return [];
  return files.map((file: unknown) => {
    const assertions: unknown =
      typeof file === "object" && file !== null ? Reflect.get(file, "assertionResults") : undefined;
    return {
      name: textField(file, "name"),
      status: textField(file, "status"),
      message: textField(file, "message"),
      assertionResults: Array.isArray(assertions) ? assertions.map(assertionOf) : undefined,
    };
  });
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
    results = parseReport(report);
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
