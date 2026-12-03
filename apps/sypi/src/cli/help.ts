import { HEADLESS_USAGE } from "../headless/args.ts";
import { FLAGS, SUBCOMMANDS, type FlagSpec } from "./table.ts";

/** `-h, --help`, `--model <model>`, `--continue [id]`. */
export function flagLabel(spec: FlagSpec): string {
  const value =
    spec.value === undefined
      ? ""
      : spec.optional === true
        ? ` [${spec.value}]`
        : ` <${spec.value}>`;
  return `${spec.short === undefined ? "    " : `${spec.short}, `}${spec.flag}${value}`;
}

/** The usage lines of a subcommand on one line, without its `Also:` note. */
const usageLine = (usage: string): string =>
  usage
    .split("\n")
    .filter((line) => line.startsWith("sypi "))
    .join("; ");

function section(title: string, rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([label]) => label.length));
  return `${title}:\n${rows.map(([label, text]) => `  ${label.padEnd(width)}  ${text}`).join("\n")}`;
}

/** The text of `sypi --help`, built from the command-line table. */
export function helpText(version: string): string {
  const row = (spec: FlagSpec): [string, string] => [flagLabel(spec), spec.summary];
  return [
    `sypi ${version}`,
    "usage: sypi [options]\n       sypi <command> [args]",
    section(
      "Commands",
      SUBCOMMANDS.map((command) => [
        command.name,
        `${command.summary} (${usageLine(command.usage)})`,
      ]),
    ),
    section("Options", FLAGS.filter((spec) => spec.headless !== true).map(row)),
    section("Headless options", FLAGS.filter((spec) => spec.headless === true).map(row)),
    `Headless runs:\n${HEADLESS_USAGE.replace(/^usage: /u, "")
      .replaceAll(/^ {7}/gmu, "")
      .replaceAll(/^/gmu, "  ")}`,
  ].join("\n\n");
}
