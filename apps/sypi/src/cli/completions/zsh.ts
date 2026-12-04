import { MODE_WORDS, negation, VISIBLE, valuesCommand } from "./shared.ts";
import type { FlagSpec } from "../table.ts";

const text = (value: string): string => value.replaceAll("'", "'\\''");
const describe = (value: string): string => text(value).replaceAll(/[[\]]/gu, "\\$&");

function action(spec: FlagSpec): string {
  if (spec.choices !== undefined) return `(${spec.choices.join(" ")})`;
  if (spec.dynamic !== undefined) return `{_sypi_values ${spec.dynamic}}`;
  if (spec.path !== undefined) return spec.path === "dir" ? "_files -/" : "_files";
  return " ";
}

/** One `_arguments` spec; `--flag=value` and `--flag value` both complete, optional values only the first. */
function option(name: string, summary: string, spec?: FlagSpec): string {
  const repeat = spec?.repeatable === true ? "*" : "";
  const description = `[${describe(summary)}]`;
  if (spec?.value === undefined || name !== spec.flag) return `'${repeat}${name}${description}'`;
  return spec.optional === true
    ? `'${name}=-${description}::${text(spec.value)}:${text(action(spec))}'`
    : `'${repeat}${name}=${description}:${text(spec.value)}:${text(action(spec))}'`;
}

export function zsh(): string {
  const options = VISIBLE.flatMap((spec) => [
    option(spec.flag, spec.summary, spec),
    ...(spec.short === undefined ? [] : [option(spec.short, spec.summary)]),
    ...(spec.negatable === true ? [option(negation(spec), `Opposite of ${spec.flag}.`)] : []),
  ]);
  const extras = MODE_WORDS.filter((mode) => mode.extras.length > 0).map((mode) => {
    const specs = mode.extras.map((extra) =>
      extra.summary === undefined ? `'${extra.name}'` : option(extra.name, extra.summary),
    );
    return `      ${mode.flag}) extra=( ${specs.join(" ")} ); break ;;`;
  });
  const words = MODE_WORDS.filter((mode) => mode.words.length > 0).map(
    (mode) => `    ${mode.flag}) compadd -- ${mode.words.join(" ")} \${extra%%\\[*} ;;`,
  );
  return `#compdef sypi
_sypi_values() {
  local line
  local -a values
  for line in "\${(@f)$(${valuesCommand("$1")})}"; do
    [[ -z $line ]] && continue
    if [[ $line == *$'\\t'* ]]; then
      values+=("\${\${line%%$'\\t'*}//:/\\\\:}:\${line#*$'\\t'}")
    else
      values+=("\${line//:/\\\\:}")
    fi
  done
  _describe -t values "$1" values
}
_sypi() {
  local state word
  local -a extra
  for word in \${words[2,CURRENT-1]}; do
    case $word in
      --) return 1 ;;
${extras.join("\n")}
    esac
  done
  _arguments -s \\
${options.map((entry) => `    ${entry} \\`).join("\n")}
    $extra \\
    '*: :->rest'
  case $state in
    rest)
      case $words[CURRENT-1] in
${words.join("\n")}
      esac
      ;;
  esac
}
_sypi "$@"
`;
}
