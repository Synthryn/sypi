import type { Settings } from "./config.ts";
import { lineDiff } from "./compare.ts";
import { count, failedOf, fit, type Run, type TestCase } from "./model.ts";
import { clip, plural } from "@synthryn/sypi/sdk/host";

/** Bytes the card may use; a host frame is 65536 and carries an envelope. */
const MAX_CARD_BYTES = 48000;
const MAX_ENTRIES = 120;
const DETAIL_LINES = 12;

export function duration(ms: number): string {
  if (ms < 1) return "<1 ms";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

/** Whether the run passed: it exited cleanly, ran something and nothing failed. */
export const succeeded = (run: Run): boolean =>
  run.exitCode === 0 && failedOf(run).length === 0 && run.errors.length === 0 && !run.timedOut;

/** One line: what a run did. */
export function summaryLine(run: Run): string {
  const parts = [
    [count(run, "passed"), "passed"],
    [count(run, "failed"), "failed"],
    [count(run, "skipped"), "skipped"],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, word]) => `${n} ${word}`);
  const ran = parts.length > 0 ? parts.join(", ") : "no tests ran";
  const end = run.timedOut ? "timed out" : run.cancelled ? "stopped" : "";
  return `${run.framework}: ${ran} in ${duration(run.durationMs)}${end === "" ? "" : ` (${end})`}`;
}

const place = (test: TestCase): string => {
  const failure = test.failure;
  const file = failure && failure.file !== "" ? failure.file : test.file;
  return file === "" ? "" : failure && failure.line > 0 ? `${file}:${failure.line}` : file;
};

const titleOf = (test: TestCase) => [...test.suite.slice(-3), test.name].join(" › ");

/** A failure the way a person reads it: where, what, and expected against actual as a diff. */
export function failureText(test: TestCase, lines = DETAIL_LINES): string {
  const failure = test.failure;
  if (!failure) return "";
  const at = place(test);
  const details = failure.details.split("\n");
  const shown = details.slice(0, lines).map((line) => `  ${clip(line, 240)}`);
  const more = details.length > lines ? [`  … ${details.length - lines} more lines`] : [];
  const diff =
    failure.expected !== undefined && failure.actual !== undefined
      ? lineDiff(failure.expected, failure.actual)
      : "";
  return [
    `✗ ${titleOf(test)}${at === "" ? "" : `  (${at})`}`,
    ...shown,
    ...more,
    ...(diff === ""
      ? []
      : ["  expected → actual:", ...diff.split("\n").map((line) => `  ${clip(line, 240)}`)]),
  ].join("\n");
}

/** Failure details, errors and notes for the card's text, cut to `chars`. */
function detailText(run: Run, config: Settings, chars: number): string {
  const failed = failedOf(run);
  const blocks = [
    ...run.errors.map((error) => `! ${clip(error, 600)}`),
    ...failed.slice(0, config.maxFailures).map((test) => failureText(test)),
    ...(failed.length > config.maxFailures
      ? [`… ${plural(failed.length - config.maxFailures, "more failure")} not described`]
      : []),
    ...(run.truncated
      ? ["The runner's output was cut at the size limit; results may be incomplete."]
      : []),
  ];
  return clip(blocks.join("\n\n"), chars);
}

/** The model's instruction after a run the user started, or "" when there is nothing to report. */
export function modelNote(run: Run, config: Settings): string {
  if (succeeded(run)) return "";
  return fit(
    [
      `The user ran the project's tests (${run.scope}, \`${run.command}\`) and it did not pass: ${summaryLine(run)}.`,
      detailText(run, config, config.reportChars),
      "Fix the failing code or tests; run tests.run with onlyFailed to check just these.",
    ].join("\n"),
    8000,
  );
}

const segment = (text: string) => text.replaceAll("/", "∕");

/** The suites-and-tests tree as path entries: file, then suites, then tests with status and time. */
function entriesOf(run: Run, showPassed: boolean): { path: string; dir: boolean }[] {
  const byFile = new Map<string, TestCase[]>();
  for (const test of run.tests) {
    const list = byFile.get(test.file) ?? [];
    byFile.set(test.file, list);
    list.push(test);
  }
  const files = [...byFile].toSorted(
    ([, a], [, b]) =>
      Number(b.some((t) => t.status === "failed")) - Number(a.some((t) => t.status === "failed")),
  );
  const out: { path: string; dir: boolean }[] = [];
  for (const [file, tests] of files) {
    const failed = tests.filter((t) => t.status === "failed").length;
    const passed = tests.filter((t) => t.status === "passed").length;
    const skipped = tests.length - failed - passed;
    const label = [
      failed > 0 && `${failed} failed`,
      passed > 0 && `${passed} passed`,
      skipped > 0 && `${skipped} skipped`,
    ]
      .filter(Boolean)
      .join(", ");
    const parts = file === "" ? [] : file.split("/");
    const head = [...parts.slice(0, -1), `${parts.at(-1) ?? "(tests)"}  ${label}`];
    const listed = tests.filter((t) => showPassed || t.status !== "passed");
    if (listed.length === 0) out.push({ path: head.join("/"), dir: false });
    for (const test of listed) {
      const mark = test.status === "passed" ? "✓" : test.status === "failed" ? "✗" : "○";
      const time =
        test.durationMs === undefined || test.status === "skipped"
          ? ""
          : `  ${duration(test.durationMs)}`;
      out.push({
        path: [...head, ...test.suite.map(segment), `${mark} ${segment(test.name)}${time}`].join(
          "/",
        ),
        dir: false,
      });
    }
  }
  return out;
}

/**
 * The tool result in the reader shape the client draws as a card: a summary line, totals, the
 * suites-and-tests tree and the failures in detail (message, location, expected against actual).
 */
export function card(run: Run, config: Settings): Record<string, unknown> {
  const all = entriesOf(run, config.showPassed);
  const build = (entries: typeof all, chars: number) => ({
    type: "tests",
    ok: succeeded(run),
    running: false,
    summary: summaryLine(run),
    count: run.tests.length,
    passed: count(run, "passed"),
    failed: count(run, "failed"),
    skipped: count(run, "skipped"),
    truncated: entries.length < all.length || run.truncated,
    meta: {
      framework: run.framework,
      command: clip(run.command, 400),
      scope: run.scope,
      duration: duration(run.durationMs),
      exit: run.exitCode === null ? (run.timedOut ? "timed out" : "killed") : String(run.exitCode),
    },
    entries: entries.map(({ path, dir }) => ({ path: clip(path, 400), dir })),
    text: detailText(run, config, chars),
  });
  let entries = all.slice(0, MAX_ENTRIES);
  let chars = config.reportChars;
  while (
    Buffer.byteLength(JSON.stringify(build(entries, chars))) > MAX_CARD_BYTES &&
    (entries.length > 1 || chars > 200)
  ) {
    entries = entries.slice(0, Math.max(1, Math.floor(entries.length * 0.8)));
    chars = Math.max(200, Math.floor(chars * 0.8));
  }
  return build(entries, chars);
}

/** The result of a call that did not start or finish a run: a refusal, or a run still going. */
export function plain(summary: string, running: boolean): Record<string, unknown> {
  return {
    type: "tests",
    ok: false,
    running,
    summary: clip(summary, 1200),
    count: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    truncated: false,
    meta: {},
    entries: [],
    text: "",
  };
}
