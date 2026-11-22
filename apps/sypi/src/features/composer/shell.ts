import type { ShellResult } from "./sources.ts";

/** The configured skill folders as a list; blanks are dropped. */
export const skillRoots = (setting: string): string[] =>
  setting
    .split(",")
    .map((root) => root.trim())
    .filter((root) => root !== "");

/** Markdown for the transcript: the command line, its output fenced, and a failure label after a non-zero exit. */
export function shellTranscript(
  line: string,
  result: Extract<ShellResult, { ok: true }>,
  exitLabel: string,
): string {
  const output = result.output.replace(/\s+$/u, "");
  let fence = "```";
  while (output.includes(fence)) fence += "`";
  const parts = [`\`${line}\``];
  if (output !== "") parts.push(`${fence}\n${output}\n${fence}`);
  if (result.exitCode !== 0) parts.push(exitLabel.replaceAll("{code}", String(result.exitCode)));
  return parts.join("\n\n");
}
