import { MODE_WORDS, negation, VISIBLE, valuesCommand } from "./shared.ts";
import type { FlagSpec } from "../table.ts";

const quote = (value: string): string =>
  `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

function values(spec: FlagSpec): string | undefined {
  if (spec.choices !== undefined) return `-a ${quote(spec.choices.join(" "))}`;
  if (spec.dynamic !== undefined) return `-a ${quote(`(${valuesCommand(spec.dynamic)})`)}`;
  return undefined;
}

function option(spec: FlagSpec): string {
  const parts = ["complete -c sypi", `-l ${spec.flag.slice(2)}`];
  if (spec.short !== undefined) parts.push(`-s ${spec.short.slice(1)}`);
  // An optional value is given only as --flag=value, which the generic rule below completes.
  if (spec.value !== undefined && spec.optional !== true) {
    if (spec.path === "file") parts.push("-r -F");
    else if (spec.path === "dir") parts.push("-x -a '(__fish_complete_directories)'");
    else parts.push("-x", values(spec) ?? "");
  }
  parts.push(`-d ${quote(spec.summary)}`);
  return parts.filter((part) => part !== "").join(" ");
}

/** The `--flag=<value>` candidates for flags whose value is optional. */
function equalsFunction(): string[] {
  const arms = VISIBLE.filter((spec) => spec.optional === true && values(spec) !== undefined).map(
    (spec) => {
      const list =
        spec.choices !== undefined
          ? `printf '${spec.flag}=%s\\n' ${spec.choices.join(" ")}`
          : `${valuesCommand(spec.dynamic ?? "")} | string replace -r '^' '${spec.flag}='`;
      return `    case '${spec.flag}=*'\n      ${list}`;
    },
  );
  return arms.length === 0
    ? []
    : [
        "function __sypi_equals_values",
        "  switch (commandline -ct)",
        ...arms,
        "  end",
        "end",
        `complete -c sypi -f -n 'string match -q -- "--*=*" (commandline -ct)' -a '(__sypi_equals_values)'`,
      ];
}

export function fish(): string {
  const lines = ["complete -c sypi -f", ...VISIBLE.map(option)];
  for (const spec of VISIBLE.filter((entry) => entry.negatable === true)) {
    lines.push(
      `complete -c sypi -l ${negation(spec).slice(2)} -d ${quote(`Opposite of ${spec.flag}.`)}`,
    );
  }
  lines.push(...equalsFunction());
  for (const mode of MODE_WORDS) {
    const name = mode.flag.slice(2);
    if (mode.words.length > 0) {
      lines.push(
        `complete -c sypi -n '__fish_prev_arg_in ${mode.flag}' -f -a ${quote(mode.words.join(" "))}`,
      );
    }
    for (const extra of mode.extras) {
      const summary = extra.summary === undefined ? "" : ` -d ${quote(extra.summary)}`;
      lines.push(
        `complete -c sypi -n '__fish_seen_argument -l ${name}' -l ${extra.name.slice(2)}${summary}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
