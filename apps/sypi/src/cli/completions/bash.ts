import { FLAG_WORDS, MODE_WORDS, VISIBLE, valuesCommand } from "./shared.ts";
import type { FlagSpec } from "../table.ts";

/** The reply for a flag's value, or undefined when the value is free text. */
function reply(spec: FlagSpec): string | undefined {
  if (spec.choices !== undefined) {
    return `COMPREPLY=( $(compgen -W "${spec.choices.join(" ")}" -- "$cur") )`;
  }
  if (spec.dynamic !== undefined) {
    return `COMPREPLY=( $(compgen -W "$(${valuesCommand(spec.dynamic)} | cut -f1)" -- "$cur") )`;
  }
  if (spec.path !== undefined) {
    return `local IFS=$'\\n'; compopt -o filenames 2>/dev/null; COMPREPLY=( $(compgen -${spec.path === "dir" ? "d" : "f"} -- "$cur") )`;
  }
  return undefined;
}

const arms = (specs: readonly FlagSpec[]): string[] =>
  specs.flatMap((spec) => {
    const text = reply(spec);
    return text === undefined ? [] : [`      ${spec.flag}) ${text} ;;`];
  });

export function bash(): string {
  const required = arms(
    VISIBLE.filter((spec) => spec.value !== undefined && spec.optional !== true),
  );
  const optional = arms(VISIBLE.filter((spec) => spec.optional === true));
  const words = MODE_WORDS.filter((mode) => mode.words.length > 0).map(
    (mode) =>
      `      ${mode.flag}) COMPREPLY=( $(compgen -W "${[...mode.words, ...mode.extras.map((extra) => extra.name)].join(" ")}" -- "$cur") ) ;;`,
  );
  const modes = MODE_WORDS.filter((mode) => mode.extras.length > 0).map(
    (mode) =>
      `      ${mode.flag}) extra="${mode.extras.map((extra) => extra.name).join(" ")}"; break ;;`,
  );
  return `_sypi() {
  local cur prev i eq=0 extra=""
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  COMPREPLY=()
  # bash splits --flag=value into three words; fold it back into flag and value.
  if [ "$cur" = "=" ]; then
    eq=1; cur=""
  elif [ "$prev" = "=" ] && [ "$COMP_CWORD" -ge 2 ]; then
    eq=1; prev="\${COMP_WORDS[COMP_CWORD-2]}"
  fi
  for ((i = 1; i < COMP_CWORD; i++)); do
    case "\${COMP_WORDS[i]}" in
      --) return ;;
${modes.join("\n")}
    esac
  done
  if [ "$eq" = 1 ] || [[ "$cur" != -* ]]; then
    if [ "$eq" = 1 ]; then
      case "$prev" in
${optional.join("\n")}
      esac
    fi
    case "$prev" in
${[...required, ...words].join("\n")}
    esac
    return
  fi
  COMPREPLY=( $(compgen -W "${FLAG_WORDS.join(" ")} $extra" -- "$cur") )
}
complete -F _sypi sypi
`;
}
