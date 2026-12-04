import {
  FLAG_WORDS,
  FORWARDED,
  MODE_WORDS,
  SPACED,
  VALUED,
  VISIBLE,
  type CompFlag,
} from "./shared.ts";

/** What to offer for a flag's value, or undefined when it is free text. Values are only ever offered, never expanded by the shell. */
function reply(spec: CompFlag): string | undefined {
  if (spec.choices !== undefined) return `_sypi_offer ${spec.choices.join(" ")}`;
  if (spec.dynamic !== undefined) return `_sypi_values ${spec.dynamic}`;
  if (spec.path !== undefined) return `_sypi_paths ${spec.path === "dir" ? "d" : "f"}`;
  return undefined;
}

const arms = (specs: readonly CompFlag[]): string[] =>
  specs.flatMap((spec) => {
    const text = reply(spec);
    return text === undefined ? [] : [`      ${spec.flag}) ${text}; return ;;`];
  });

/** The statements that offer a mode's flags: those that need an earlier word or flag only once it is there. */
function modeFlags(flags: readonly CompFlag[]): string {
  const plain = flags.filter((spec) => spec.needs === undefined).map((spec) => spec.flag);
  return [
    `_sypi_flags ${plain.join(" ")}`,
    ...flags
      .filter((spec) => spec.needs !== undefined)
      .map((spec) =>
        spec.needs === "word"
          ? `[ "$word" = 1 ] && _sypi_flags ${spec.flag}`
          : `[[ "$seen" == *" ${spec.needs} "* ]] && _sypi_flags ${spec.flag}`,
      ),
  ].join("; ");
}

export function bash(): string {
  const required = arms(VALUED.filter((spec) => spec.optional !== true));
  const optional = arms(VISIBLE.filter((spec) => spec.optional === true));
  const words = MODE_WORDS.filter((mode) => mode.words.length > 0).map(
    (mode) => `      ${mode.flag}) _sypi_offer ${mode.words.join(" ")} ;;`,
  );
  const inside = MODE_WORDS.map((mode) => `      ${mode.flag}) ${modeFlags(mode.flags)} ;;`);
  return `_sypi_offer() {
  local word
  for word in "$@"; do [[ $word == "$cur"* ]] && COMPREPLY+=("$word"); done
  return 0
}
_sypi_flags() {
  local flag
  for flag in "$@"; do [[ $seen == *" $flag "* ]] || _sypi_offer "$flag"; done
  return 0
}
_sypi_lines() {
  local line
  while IFS= read -r line; do [[ $line == "$cur"* ]] && COMPREPLY+=("$line"); done
  return 0
}
_sypi_values() {
  local line
  # Quoted as the shell reads it back, so a value lands on the line literally.
  while IFS= read -r line; do
    [[ -n $line && $line == "$cur"* ]] && printf -v line '%q' "$line" && COMPREPLY+=("$line")
  done < <(sypi --complete-values "$1" "\${forward[@]}" 2>/dev/null | cut -f1)
  return 0
}
_sypi_paths() {
  compopt -o filenames 2>/dev/null
  _sypi_lines < <(compgen -"$1" -- "$cur")
}
_sypi() {
  local cur prev i n w eq=0 mode="" word=0 seen=" "
  local -a forward=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  COMPREPLY=()
  # bash splits --flag=value into three words; fold it back into flag and value.
  if [ "$cur" = "=" ]; then
    eq=1; cur=""
  elif [ "$prev" = "=" ] && [ "$COMP_CWORD" -ge 2 ]; then
    eq=1; prev="\${COMP_WORDS[COMP_CWORD-2]}"
  fi
  # Which mode the line is in, whether it has its word yet, and where SyPi reads from.
  for ((i = 1; i < COMP_CWORD; i++)); do
    w="\${COMP_WORDS[i]}"
    case "$w" in
      --) return ;;
      ${SPACED.join("|")})
        n=$((i + 1))
        [ "\${COMP_WORDS[n]}" = "=" ] && n=$((n + 1))
        case "$w" in
          ${FORWARDED.join("|")}) [ "$n" -lt "$COMP_CWORD" ] && forward+=("$w=\${COMP_WORDS[n]}") ;;
        esac
        i=$n
        [ -n "$mode" ] && seen+="$w "
        continue ;;
    esac
    if [ -z "$mode" ]; then
      case "$w" in
        ${MODE_WORDS.map((mode) => mode.flag).join("|")}) mode="$w" ;;
      esac
    elif [ "$w" = "=" ]; then
      :
    elif [[ "$w" == -* ]]; then
      seen+="$w "
    else
      word=1
    fi
  done
  if [ "$eq" = 1 ] || [[ "$cur" != -* ]]; then
    if [ "$eq" = 1 ]; then
      case "$prev" in
${optional.join("\n")}
      esac
    fi
    case "$prev" in
${required.join("\n")}
    esac
    if [ -n "$mode" ] && [ "$word" = 0 ]; then
      case "$mode" in
${words.join("\n")}
      esac
    fi
    return
  fi
  if [ -z "$mode" ]; then
    _sypi_offer ${FLAG_WORDS.join(" ")}
  else
    case "$mode" in
${inside.join("\n")}
    esac
  fi
}
complete -F _sypi sypi
`;
}
