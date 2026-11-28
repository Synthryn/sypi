import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Framework } from "./config.ts";

export type Status = "passed" | "failed" | "skipped";

export interface Failure {
  /** The first line of what went wrong. */
  readonly message: string;
  /** The rest of the message, without stack frames. */
  readonly details: string;
  /** Workspace-relative file and 1-based line of the failing assertion, when the output names one. */
  readonly file: string;
  readonly line: number;
  readonly expected: string | undefined;
  readonly actual: string | undefined;
}

export interface TestCase {
  /** What a rerun of just this test needs, in the framework's own spelling. */
  readonly id: string;
  /** Workspace-relative file, or "" when the framework does not say. */
  readonly file: string;
  /** Enclosing suites, outermost first; the file is not part of it. */
  readonly suite: readonly string[];
  readonly name: string;
  readonly status: Status;
  readonly durationMs: number | undefined;
  readonly failure: Failure | undefined;
}

export interface Parsed {
  readonly tests: readonly TestCase[];
  /** Problems of the run itself: a build that failed, a file that did not load. */
  readonly errors: readonly string[];
}

/** A finished (or killed) run, as the panel and the result tell it. */
export interface Run {
  readonly framework: Framework;
  /** What was selected, in words: `all tests`, `file src/a.test.ts`, `the failed tests`. */
  readonly scope: string;
  readonly command: string;
  readonly trigger: "tool" | "command" | "panel";
  readonly startedAt: number;
  readonly durationMs: number;
  /** `null` when the process never exited with a code (killed or timed out). */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  /** The output hit `maxOutputBytes` and was cut. */
  readonly truncated: boolean;
  readonly tests: readonly TestCase[];
  readonly errors: readonly string[];
}

export const failedOf = (run: Run) => run.tests.filter((test) => test.status === "failed");
export const count = (run: Run, status: Status) =>
  run.tests.filter((test) => test.status === status).length;

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "gu");
export const stripAnsi = (text: string): string => text.replace(ANSI, "");

/** `s` cut to at most `max` characters, with an ellipsis when something was dropped. */
export const clip = (s: string, max: number): string =>
  s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;

/** `s` cut to at most `bytes` UTF-8 bytes. */
export function fit(s: string, bytes: number): string {
  const clean = s.replaceAll("\0", "");
  return Buffer.byteLength(clean) <= bytes
    ? clean
    : Buffer.from(clean)
        .subarray(0, bytes)
        .toString("utf8")
        .replace(/\uFFFD+$/u, "");
}

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** `path` relative to `root` with `/` separators, or undefined when it lies outside or inside node_modules. */
export function inWorkspace(root: string, path: string): string | undefined {
  const absolute = path.startsWith("file://") ? fileURLToPath(path) : path;
  const rel = relative(root, isAbsolute(absolute) ? absolute : resolve(root, absolute));
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  const parts = rel.split(sep);
  return parts.includes("node_modules") ? undefined : parts.join("/");
}

/**
 * The first stack frame inside the workspace: `at f (/w/src/a.ts:4:9)`, `at /w/a.js:3:1`,
 * `❯ /w/a.ts:4:9`, `file:///w/a.ts:4:9`.
 */
export function locate(root: string, text: string): { file: string; line: number } | undefined {
  for (const match of text.matchAll(/((?:file:\/\/)?\/[^\s():]+):(\d+)(?::\d+)?/gu)) {
    const file = inWorkspace(root, match[1] ?? "");
    if (file !== undefined) return { file, line: Number(match[2]) };
  }
  return undefined;
}

export const NO_FAILURE = { file: "", line: 0, expected: undefined, actual: undefined } as const;
