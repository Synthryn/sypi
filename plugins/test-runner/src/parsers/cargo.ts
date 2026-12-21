import { inWorkspace, type Parsed, type Status, type TestCase } from "../model.ts";
import type { ParseInput } from "./types.ts";
import { clip } from "@synthryn/sypi/sdk/host";

const RESULT = /^test (.+?) \.\.\. (ok|FAILED|ignored)(?:, .*| .*)?$/u;

/** `cargo test` output: one line per test, then each failure's panic message under `---- name stdout ----`. */
export function parseCargo({ root, stdout, stderr }: ParseInput): Parsed {
  const status = new Map<string, Status>();
  for (const line of stdout.split("\n")) {
    const match = RESULT.exec(line);
    if (match)
      status.set(
        match[1] as string,
        match[2] === "ok" ? "passed" : match[2] === "FAILED" ? "failed" : "skipped",
      );
  }
  const blocks = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of stdout.split("\n")) {
    const head = /^---- (.+) stdout ----$/u.exec(line);
    if (head) {
      current = [];
      blocks.set(head[1] as string, current);
    } else if (/^failures:$/u.test(line) || line.startsWith("test result:")) current = undefined;
    else current?.push(line);
  }
  const tests: TestCase[] = [];
  for (const [path, state] of status) {
    const parts = path.split("::");
    const text = (blocks.get(path) ?? []).join("\n").trim();
    const panic = /panicked at (\S+?):(\d+):\d+:?\n?([\s\S]*)$/u.exec(text);
    const message = (panic?.[3] ?? text).split(/\nnote: /u)[0]?.trim() ?? "";
    const sides = /\n?\s*left: (.*)\n\s*right: (.*)/u.exec(message);
    tests.push({
      id: path,
      file: inWorkspace(root, panic?.[1] ?? "") ?? "",
      suite: parts.slice(0, -1),
      name: parts.at(-1) ?? path,
      status: state,
      durationMs: undefined,
      failure:
        state === "failed"
          ? {
              message: clip(message.split("\n")[0] ?? "panicked", 400),
              details: clip(message, 4000),
              file: inWorkspace(root, panic?.[1] ?? "") ?? "",
              line: Number(panic?.[2] ?? 0),
              // assert_eq!(actual, expected): the left side is the value under test.
              expected: sides?.[2]?.trim(),
              actual: sides?.[1]?.trim(),
            }
          : undefined,
    });
  }
  // Only a failing test names its file; the others share it with their top-level module.
  const fileOf = new Map<string, string>();
  for (const test of tests) if (test.file !== "") fileOf.set(test.suite[0] ?? test.name, test.file);
  const located = tests.map((test) =>
    test.file === "" ? { ...test, file: fileOf.get(test.suite[0] ?? test.name) ?? "" } : test,
  );
  const errors = stderr
    .split("\n")
    .filter((line) => /^error(?:\[\w+\])?: /u.test(line) && !line.startsWith("error: test failed"))
    .slice(0, 5)
    .map((line) => clip(line, 300));
  return { tests: located, errors };
}
