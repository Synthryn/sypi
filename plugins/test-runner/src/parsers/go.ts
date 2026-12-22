import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { failureOf } from "../failure.ts";
import { type Parsed, type Status, type TestCase } from "../model.ts";
import type { ParseInput } from "./types.ts";
import { clip } from "@synthryn/sypi/sdk/host";

interface Event {
  Action?: string | undefined;
  Package?: string | undefined;
  Test?: string | undefined;
  Output?: string | undefined;
  Elapsed?: number | undefined;
}

/** One `go test -json` line with every field checked; a line that is not an object throws. */
function parseEvent(line: string): Event {
  const value: unknown = JSON.parse(line);
  if (typeof value !== "object" || value === null) throw new Error("Not an event");
  const text = (key: string) => {
    const field: unknown = Reflect.get(value, key);
    return typeof field === "string" ? field : undefined;
  };
  const elapsed: unknown = Reflect.get(value, "Elapsed");
  return {
    Action: text("Action"),
    Package: text("Package"),
    Test: text("Test"),
    Output: text("Output"),
    Elapsed: typeof elapsed === "number" ? elapsed : undefined,
  };
}

const FRAME = /^\s*(?:=== |--- |FAIL$|PASS$|FAIL\t|ok\s|\?\s)/u;

/** The module line of the workspace's go.mod, which package import paths start with. */
function moduleOf(root: string): string | undefined {
  return existsSync(join(root, "go.mod"))
    ? /^module\s+(\S+)/mu.exec(readFileSync(join(root, "go.mod"), "utf8"))?.[1]
    : undefined;
}

/** `go test -json`: one event per line; a test's output lines are its failure message. */
export function parseGo({ root, stdout }: ParseInput): Parsed {
  const output = new Map<string, string[]>();
  const done = new Map<string, { status: Status; elapsed: number }>();
  const packages = new Map<string, { failed: boolean; lines: string[]; tests: number }>();
  for (const raw of stdout.split("\n")) {
    let event: Event;
    try {
      event = parseEvent(raw);
    } catch {
      continue;
    }
    const pkg = event.Package ?? "";
    const own = packages.get(pkg) ?? { failed: false, lines: [], tests: 0 };
    packages.set(pkg, own);
    if (event.Test === undefined) {
      if (event.Action === "output") own.lines.push(event.Output ?? "");
      if (event.Action === "fail") own.failed = true;
      continue;
    }
    const key = `${pkg}\t${event.Test}`;
    if (event.Action === "output") {
      const lines = output.get(key) ?? [];
      output.set(key, lines);
      lines.push(event.Output ?? "");
    } else if (event.Action === "pass" || event.Action === "fail" || event.Action === "skip") {
      own.tests++;
      done.set(key, {
        status: event.Action === "pass" ? "passed" : event.Action === "fail" ? "failed" : "skipped",
        elapsed: (event.Elapsed ?? 0) * 1000,
      });
    }
  }
  const parents = new Set<string>();
  for (const key of done.keys())
    for (let at = key.indexOf("/"); at >= 0; at = key.indexOf("/", at + 1))
      parents.add(key.slice(0, at));
  const mod = moduleOf(root);
  const tests: TestCase[] = [];
  for (const [key, { status, elapsed }] of done) {
    const [pkg = "", path = ""] = key.split("\t");
    const lines = (output.get(key) ?? [])
      .join("")
      .split("\n")
      .filter((l) => !FRAME.test(l) && l.trim() !== "");
    // A parent that failed only because a subtest did says nothing of its own.
    if (parents.has(key) && lines.length === 0) continue;
    const parts = path.split("/");
    const dir = mod !== undefined && pkg.startsWith(`${mod}/`) ? pkg.slice(mod.length + 1) : "";
    const at = /(\S+\.go):(\d+)/u.exec(lines.join("\n"));
    const file = at?.[1] === undefined ? "" : [dir, at[1]].filter(Boolean).join("/");
    tests.push({
      id: key,
      file,
      suite: [pkg, ...parts.slice(0, -1)],
      name: parts.at(-1) ?? path,
      status,
      durationMs: elapsed,
      failure:
        status === "failed"
          ? failureOf(root, lines.map((l) => l.trim()).join("\n") || "failed", {
              file,
              line: Number(at?.[2] ?? 0),
            })
          : undefined,
    });
  }
  // Only a failing test names its file; the others take the one file their package's failures share.
  const filesOf = new Map<string, Set<string>>();
  for (const test of tests)
    if (test.file !== "")
      filesOf.set(
        test.suite[0] ?? "",
        (filesOf.get(test.suite[0] ?? "") ?? new Set()).add(test.file),
      );
  const located = tests.map((test) => {
    const files = filesOf.get(test.suite[0] ?? "");
    return test.file === "" && files?.size === 1
      ? { ...test, file: [...files][0] as string }
      : test;
  });
  // A package that failed before running any test (it did not build) explains itself in its output.
  const errors = [...packages]
    .filter(([name, p]) => name !== "" && p.failed && p.tests === 0)
    .map(([name, p]) =>
      clip(
        `${name}: ${
          p.lines
            .join("")
            .split("\n")
            .filter((l) => !FRAME.test(l) && l.trim() !== "")
            .join("\n") || "failed"
        }`,
        600,
      ),
    );
  return { tests: located, errors };
}
