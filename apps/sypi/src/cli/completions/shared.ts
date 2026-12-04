import { FLAGS, type FlagSpec } from "../table.ts";

/** The flags the scripts offer: everything the table does not hide. */
export const VISIBLE: readonly FlagSpec[] = FLAGS.filter((spec) => spec.hidden !== true);

/** `--no-<name>` for a negatable switch. */
export const negation = (spec: FlagSpec): string => `--no-${spec.flag.slice(2)}`;

/** Every spelling a script offers at a flag position. */
export const FLAG_WORDS: readonly string[] = VISIBLE.flatMap((spec) => [
  spec.flag,
  ...(spec.short === undefined ? [] : [spec.short]),
  ...(spec.negatable === true ? [negation(spec)] : []),
]);

const EXTRA_SUMMARIES: Readonly<Record<string, string>> = {
  "--install": "Write the script to its completion directory.",
  "--yes": "Write without asking.",
};

export interface ModeWords {
  readonly flag: string;
  /** The words that may follow the mode flag. */
  readonly words: readonly string[];
  /** The mode's own flags that are not in the table. */
  readonly extras: readonly { name: string; summary: string | undefined }[];
}

/** The modes a script knows words and own flags for. */
export const MODE_WORDS: readonly ModeWords[] = VISIBLE.flatMap((spec) => {
  if (spec.mode === undefined) return [];
  const extras = (spec.mode.flags ?? [])
    .filter((name) => !FLAGS.some((entry) => entry.flag === name))
    .map((name) => ({ name, summary: EXTRA_SUMMARIES[name] }));
  const words = spec.mode.words ?? [];
  return words.length === 0 && extras.length === 0 ? [] : [{ flag: spec.flag, words, extras }];
});

/** The shell command that lists a dynamic flag's values, one per line (sessions: `id<TAB>title`). */
export const valuesCommand = (kind: string): string => `sypi --complete-values ${kind} 2>/dev/null`;
