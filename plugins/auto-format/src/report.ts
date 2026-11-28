import type { ReportMode } from "./config.ts";
import type { FileResult, Report } from "./format.ts";

const MAX_NOTE_BYTES = 8000;
/** Bytes the card may use; a host frame is 65536 and carries an envelope. */
const MAX_CARD_BYTES = 48000;

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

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

const counts = (r: FileResult) => `+${r.added} −${r.removed}`;
const formatted = (report: Report) => report.results.filter((r) => r.status === "formatted");
const failed = (report: Report) => report.results.filter((r) => r.status === "failed");

/** One line: what a run did. */
export function summaryLine(report: Report): string {
  const done = formatted(report).length;
  const unchanged = report.results.filter((r) => r.status === "unchanged").length;
  const broke = failed(report).length;
  const skipped = report.results.filter((r) => r.status === "skipped").length;
  return (
    [
      done > 0 && `formatted ${plural(done, "file")}`,
      unchanged > 0 && `${unchanged} already clean`,
      broke > 0 && `${broke} failed`,
      skipped > 0 && `${skipped} skipped`,
    ]
      .filter(Boolean)
      .join(", ") || "nothing to format"
  );
}

/** A result row in words: `src/a.ts: reformatted by oxfmt (+3 −2)`. */
export function lineOf(r: FileResult): string {
  switch (r.status) {
    case "formatted":
      return `${r.path}: reformatted by ${r.tool} (${counts(r)})`;
    case "unchanged":
      return `${r.path}: already formatted (${r.tool})`;
    case "failed":
      return `${r.path}: ${r.tool} failed: ${r.detail}`;
    case "skipped":
      return `${r.path}: skipped: ${r.detail}`;
  }
}

/**
 * What the model is told on its next request after a run changed or broke files, so its next edit
 * starts from the file as it now is. Empty when nothing happened worth saying or the mode is `off`.
 */
export function note(report: Report, mode: ReportMode, chars: number): string {
  const changed = formatted(report);
  const broke = failed(report);
  if (mode === "off" || (changed.length === 0 && broke.length === 0)) return "";
  const lines = [
    "Auto-format ran after your last file changes. The files on disk may now differ from what you wrote:",
    ...[...changed, ...broke].map((r) => `- ${lineOf(r)}`),
  ];
  const diff = changed.map((r) => r.diff).join("");
  if (mode === "diff" && diff !== "") {
    const shown =
      diff.length > chars
        ? `${diff.slice(0, chars)}\n… (${plural(diff.slice(chars).split("\n").length - 1, "more diff line")} not shown)\n`
        : diff;
    lines.push("The formatter's changes to your version:", shown.trimEnd());
  }
  if (changed.length > 0)
    lines.push(
      "Base your next edit on this formatted version; read the file again if your planned change touches these lines.",
    );
  return fit(lines.join("\n"), MAX_NOTE_BYTES);
}

/**
 * The tool result in the reader shape the client draws as a card: a summary, a table of files and the
 * formatter's changes as a diff below it.
 */
export function card(report: Report): Record<string, unknown> {
  const changed = formatted(report);
  const diff = changed.map((r) => r.diff).join("");
  const build = (text: string) => ({
    type: "format",
    summary: summaryLine(report),
    count: report.results.length,
    formatted: changed.length,
    failed: failed(report).length,
    truncated: text.length < diff.length,
    columns: ["file", "formatter", "result"],
    rows: report.results.map((r) => [
      r.path.slice(0, 380),
      r.tool || "-",
      (r.status === "formatted"
        ? counts(r)
        : r.detail
          ? `${r.status}: ${r.detail}`
          : r.status
      ).slice(0, 380),
    ]),
    text,
  });
  let text = fit(diff, MAX_CARD_BYTES - 8000);
  while (Buffer.byteLength(JSON.stringify(build(text))) > MAX_CARD_BYTES && text.length > 0)
    text = fit(text, Math.floor(Buffer.byteLength(text) * 0.8));
  return build(text);
}
