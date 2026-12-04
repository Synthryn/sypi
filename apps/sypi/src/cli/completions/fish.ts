import {
  FORWARDED,
  MODE_WORDS,
  negation,
  SPACED,
  VISIBLE,
  type CompFlag,
  type ModeWords,
} from "./shared.ts";

const quote = (value: string): string =>
  `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

/** The values of a dynamic flag; the function below adds the SyPi locations already typed on the line. */
const valuesCommand = (kind: string): string => `__sypi_values ${kind}`;

function values(spec: CompFlag): string | undefined {
  if (spec.choices !== undefined) return `-a ${quote(spec.choices.join(" "))}`;
  if (spec.dynamic !== undefined) return `-a ${quote(`(${valuesCommand(spec.dynamic)})`)}`;
  return undefined;
}

/** Where a flag is offered: outside any mode (`''`) or inside the modes that take it. */
function where(modes: readonly string[], needs?: CompFlag["needs"]): string {
  const after =
    needs === undefined
      ? ""
      : needs === "word"
        ? "; and test $__sypi_w = 1"
        : `; and contains -- ${needs} $__sypi_seen`;
  return `-n ${quote(`__sypi_scan; and __sypi_in ${modes.join(" ")}${after}`)}`;
}

function option(spec: CompFlag, short: string | undefined, condition: string): string {
  const parts = ["complete -c sypi", `-l ${spec.flag.slice(2)}`, condition];
  if (short !== undefined) parts.push(`-s ${short.slice(1)}`);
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

/** The modes (by flag) that take a flag, for a table flag; all of a mode's own flags belong to it. */
function takenBy(flag: string): string[] {
  return MODE_WORDS.filter((mode) => mode.flags.some((entry) => entry.flag === flag)).map(
    (mode) => mode.flag,
  );
}

const helpers = (): string[] => [
  // Fish evaluates a completion's values as lines, never as code.
  "function __sypi_values",
  "  set -l args",
  "  set -l tokens (commandline -opc)",
  "  for i in (seq (count $tokens))",
  "    switch $tokens[$i]",
  `      case ${FORWARDED.map((flag) => quote(`${flag}=*`)).join(" ")}`,
  "        set -a args $tokens[$i]",
  `      case ${FORWARDED.join(" ")}`,
  "        set -l n (math $i + 1)",
  "        test $n -le (count $tokens); and set -a args $tokens[$i]=$tokens[$n]",
  "    end",
  "  end",
  "  sypi --complete-values $argv[1] $args 2>/dev/null",
  "end",
  // Sets __sypi_m (the mode flag, or ''), __sypi_w (1 once the mode has its word) and __sypi_seen (its flags so far).
  "function __sypi_scan",
  "  set -g __sypi_m ''",
  "  set -g __sypi_w 0",
  "  set -g __sypi_seen",
  "  set -l skip 0",
  "  set -l tokens (commandline -opc)",
  "  set -e tokens[1]",
  "  for t in $tokens",
  "    if test $skip = 1",
  "      set skip 0",
  "      continue",
  "    end",
  '    if test -z "$__sypi_m"',
  `      contains -- $t ${MODE_WORDS.map((mode) => mode.flag).join(" ")}; and set -g __sypi_m $t`,
  "      continue",
  "    end",
  "    switch $t",
  "      case '--'",
  "        break",
  `      case ${SPACED.join(" ")}`,
  "        set skip 1",
  "      case '-*'",
  "        set -ga __sypi_seen $t",
  "      case '*'",
  "        set -g __sypi_w 1",
  "    end",
  "  end",
  "  return 0",
  "end",
  "function __sypi_in",
  '  contains -- "$__sypi_m" $argv',
  "end",
];

function modeLines(mode: ModeWords): string[] {
  const lines = mode.flags
    .filter((spec) => !VISIBLE.some((entry) => entry.flag === spec.flag))
    .map((spec) => option(spec, undefined, where([mode.flag], spec.needs)));
  if (mode.words.length > 0) {
    lines.push(
      `complete -c sypi -f -n '__sypi_scan; and __sypi_in ${mode.flag}; and test $__sypi_w = 0' -a ${quote(mode.words.join(" "))}`,
    );
  }
  return lines;
}

export function fish(): string {
  const lines = ["complete -c sypi -f", ...helpers()];
  for (const spec of VISIBLE) {
    const modes = spec.mode === undefined ? takenBy(spec.flag) : [];
    lines.push(option(spec, spec.short, where(["''", ...modes])));
  }
  for (const spec of VISIBLE.filter((entry) => entry.negatable === true)) {
    lines.push(
      `complete -c sypi -l ${negation(spec).slice(2)} ${where(["''"])} -d ${quote(`Opposite of ${spec.flag}.`)}`,
    );
  }
  lines.push(...equalsFunction());
  for (const mode of MODE_WORDS) lines.push(...modeLines(mode));
  return `${lines.join("\n")}\n`;
}
