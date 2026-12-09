import { FORWARDED, MODE_WORDS, negation, SPACED, VISIBLE, type CompFlag } from "./shared.ts";
import type { FlagSpec } from "../table.ts";

const text = (value: string): string => value.replaceAll("'", "'\\''");
const describe = (value: string): string => text(value).replaceAll(/[[\]]/gu, "\\$&");

function action(spec: CompFlag): string {
  if (spec.choices !== undefined) return `(${spec.choices.join(" ")})`;
  if (spec.dynamic !== undefined) return `{_sypi_values ${spec.dynamic}}`;
  if (spec.path !== undefined) return spec.path === "dir" ? "_files -/" : "_files";
  return " ";
}

/** One `_arguments` spec; `--flag=value` and `--flag value` both complete, optional values only the first. */
function option(name: string, summary: string, spec?: CompFlag): string {
  const repeat = spec?.repeatable === true ? "*" : "";
  const description = `[${describe(summary)}]`;
  if (spec?.value === undefined || name !== spec.flag) return `'${repeat}${name}${description}'`;
  return spec.optional === true
    ? `'${name}=-${description}::${text(spec.value)}:${text(action(spec))}'`
    : `'${repeat}${name}=${description}:${text(spec.value)}:${text(action(spec))}'`;
}

/** A mode's specs: those that need an earlier word or flag are added only once it is there. */
function modeSpecs(flags: readonly CompFlag[]): string {
  const plain = flags
    .filter((spec) => spec.needs === undefined)
    .map((spec) => option(spec.flag, spec.summary, spec));
  return [
    `specs=( ${plain.join(" ")} )`,
    ...flags
      .filter((spec) => spec.needs !== undefined)
      .map(
        (spec) =>
          `${spec.needs === "word" ? "(( word ))" : `[[ $seen == *" ${spec.needs} "* ]]`} && specs+=( ${option(spec.flag, spec.summary, spec)} )`,
      ),
  ].join("; ");
}

export function zsh(): string {
  const options = VISIBLE.flatMap((spec: FlagSpec) => [
    option(spec.flag, spec.summary, spec),
    ...(spec.short === undefined ? [] : [option(spec.short, spec.summary)]),
    ...(spec.alias === undefined ? [] : [option(spec.alias, spec.summary, spec)]),
    ...(spec.negatable === true ? [option(negation(spec), `Opposite of ${spec.flag}.`)] : []),
  ]);
  const inside = MODE_WORDS.map((mode) => `    ${mode.flag}) ${modeSpecs(mode.flags)} ;;`);
  const words = MODE_WORDS.filter((mode) => mode.words.length > 0).map(
    (mode) => `        ${mode.flag}) compadd -- ${mode.words.join(" ")} ;;`,
  );
  return `#compdef sypi
# Values are handed to _describe as array elements, so none is ever evaluated.
_sypi_values() {
  local line
  local -a values
  for line in "\${(@f)$(sypi --complete-values "$1" "\${fwd[@]}" 2>/dev/null)}"; do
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
  local state w mode="" seen=" " word=0 i n
  local -a fwd specs
  # Which mode the line is in, whether it has its word yet, and where SyPi reads from.
  for (( i = 2; i < CURRENT; i++ )); do
    w=$words[i]
    case $w in
      --) return 1 ;;
      ${SPACED.join("|")})
        n=$(( i + 1 ))
        case $w in
          ${FORWARDED.join("|")}) (( n < CURRENT )) && fwd+=("$w=$words[n]") ;;
        esac
        i=$n
        continue ;;
      ${FORWARDED.map((flag) => `${flag}=*`).join("|")}) fwd+=("$w"); continue ;;
    esac
    if [[ -z $mode ]]; then
      case $w in
        ${MODE_WORDS.map((mode) => mode.flag).join("|")}) mode=$w ;;
      esac
    elif [[ $w == -* ]]; then
      seen+="$w "
    else
      word=1
    fi
  done
  case $mode in
${inside.join("\n")}
    *) specs=(
${options.map((entry) => `      ${entry}`).join("\n")}
    ) ;;
  esac
  _arguments -s $specs '*: :->rest'
  case $state in
    rest)
      if (( ! word )); then
        case $mode in
${words.join("\n")}
        esac
      fi
      ;;
  esac
}
_sypi "$@"
`;
}
