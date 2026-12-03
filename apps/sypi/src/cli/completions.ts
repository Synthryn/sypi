import { FLAGS, SHELLS, SUBCOMMANDS, type FlagSpec } from "./table.ts";
import { reportUsage, UsageError, USAGE_EXIT } from "./usage.ts";

type Shell = (typeof SHELLS)[number];

const names = (spec: FlagSpec): string[] => [
  spec.flag,
  ...(spec.short === undefined ? [] : [spec.short]),
];

function bash(): string {
  const arms = FLAGS.filter((spec) => spec.value !== undefined).map((spec) => {
    const reply =
      spec.choices !== undefined
        ? `COMPREPLY=( $(compgen -W "${spec.choices.join(" ")}" -- "$cur") )`
        : spec.path === "dir"
          ? 'COMPREPLY=( $(compgen -d -- "$cur") )'
          : spec.path === "file"
            ? 'COMPREPLY=( $(compgen -f -- "$cur") )'
            : "COMPREPLY=()";
    return `    ${names(spec).join("|")}) ${reply}; return ;;`;
  });
  const subcommands = SUBCOMMANDS.flatMap((command) =>
    command.choices === undefined
      ? []
      : [
          `    ${command.name}) COMPREPLY=( $(compgen -W "${command.choices.join(" ")}" -- "$cur") ); return ;;`,
        ],
  );
  return `_sypi() {
  local cur prev words
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  case "$prev" in
${[...arms, ...subcommands].join("\n")}
  esac
  words="${FLAGS.flatMap(names).join(" ")}"
  if [ "$COMP_CWORD" -eq 1 ]; then words="$words ${SUBCOMMANDS.map((c) => c.name).join(" ")}"; fi
  COMPREPLY=( $(compgen -W "$words" -- "$cur") )
}
complete -F _sypi sypi
`;
}

const zshText = (text: string): string =>
  text.replaceAll("'", "'\\''").replaceAll(/[[\]]/gu, "\\$&");

function zsh(): string {
  const specs = FLAGS.flatMap((spec) =>
    names(spec).map((name) => {
      const action =
        spec.value === undefined
          ? ""
          : `:${spec.value}:${
              spec.choices !== undefined
                ? `(${spec.choices.join(" ")})`
                : spec.path === "dir"
                  ? "_files -/"
                  : spec.path === "file"
                    ? "_files"
                    : " "
            }`;
      const colon = spec.optional === true && action !== "" ? `:${action}` : action;
      return `    '${spec.repeatable === true ? "*" : ""}${name}[${zshText(spec.summary)}]${zshText(colon)}' \\`;
    }),
  );
  const described = SUBCOMMANDS.map((c) => `'${c.name}:${zshText(c.summary)}'`).join(" ");
  const arms = SUBCOMMANDS.flatMap((command) =>
    command.choices === undefined
      ? []
      : [`      ${command.name}) _values shell ${command.choices.join(" ")} ;;`],
  );
  return `#compdef sypi
_sypi_commands() {
  local -a commands
  commands=(${described})
  _describe command commands
}
_sypi() {
  local state
  _arguments -s \\
${specs.join("\n")}
    '1: :_sypi_commands' \\
    '*:: :->args'
  case $state in
    args)
      case $words[1] in
${arms.join("\n")}
      esac
      ;;
  esac
}
_sypi "$@"
`;
}

const fishText = (text: string): string =>
  `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

function fish(): string {
  const flags = FLAGS.map((spec) => {
    const parts = ["complete -c sypi"];
    parts.push(`-l ${spec.flag.slice(2)}`);
    if (spec.short !== undefined) parts.push(`-s ${spec.short.slice(1)}`);
    if (spec.value !== undefined && spec.optional !== true) {
      if (spec.choices !== undefined) parts.push(`-x -a ${fishText(spec.choices.join(" "))}`);
      else if (spec.path === "dir") parts.push("-r -a '(__fish_complete_directories)'");
      else if (spec.path === "file") parts.push("-r -F");
      else parts.push("-x");
    }
    parts.push(`-d ${fishText(spec.summary)}`);
    return parts.join(" ");
  });
  const commands = SUBCOMMANDS.flatMap((command) => [
    `complete -c sypi -n __fish_use_subcommand -f -a ${command.name} -d ${fishText(command.summary)}`,
    ...(command.choices === undefined
      ? []
      : [
          `complete -c sypi -n '__fish_seen_subcommand_from ${command.name}' -f -a ${fishText(command.choices.join(" "))}`,
        ]),
  ]);
  return `${[...flags, ...commands].join("\n")}\n`;
}

const GENERATORS: Readonly<Record<Shell, () => string>> = { bash, zsh, fish };

/** The completion script for `shell`, generated from the command-line table. */
export const generate = (shell: Shell): string => GENERATORS[shell]();

export async function run(args: readonly string[]): Promise<number> {
  const shell = SHELLS.find((candidate) => candidate === args[0]);
  if (shell === undefined || args.length !== 1) {
    reportUsage(new UsageError("usage: sypi completions bash|zsh|fish"));
    return USAGE_EXIT;
  }
  process.stdout.write(generate(shell));
  return 0;
}
