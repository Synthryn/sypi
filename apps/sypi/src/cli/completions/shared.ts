import { FLAGS, type FlagSpec, type ModeFlag } from "../table.ts";

/** The flags the scripts offer: everything the table does not hide. */
export const VISIBLE: readonly FlagSpec[] = FLAGS.filter((spec) => spec.hidden !== true);

/** `--no-<name>` for a negatable switch. */
export const negation = (spec: FlagSpec): string => `--no-${spec.flag.slice(2)}`;

/** Every spelling a script offers at a flag position outside a mode. */
export const FLAG_WORDS: readonly string[] = VISIBLE.flatMap((spec) => [
  spec.flag,
  ...(spec.alias === undefined ? [] : [spec.alias]),
  ...(spec.short === undefined ? [] : [spec.short]),
  ...(spec.negatable === true ? [negation(spec)] : []),
]);

/** A flag a script completes: a table flag or one only a mode takes. */
export type CompFlag = Pick<
  FlagSpec,
  "flag" | "value" | "optional" | "repeatable" | "choices" | "dynamic" | "path" | "summary"
> &
  Pick<ModeFlag, "needs">;

export interface ModeWords {
  readonly flag: string;
  /** The words that may follow the mode flag. */
  readonly words: readonly string[];
  /** The mode's own flags, then the table flags it accepts: all a script offers inside the mode. */
  readonly flags: readonly CompFlag[];
}

/** The modes a script completes inside of. */
export const MODE_WORDS: readonly ModeWords[] = VISIBLE.flatMap((spec) => {
  if (spec.mode === undefined) return [];
  const globals = (spec.mode.globals ?? []).map((name) => {
    const found = FLAGS.find((entry) => entry.flag === name);
    if (found === undefined) throw new Error(`${spec.flag} accepts unknown flag ${name}`);
    return found;
  });
  return [
    {
      flag: spec.flag,
      words: spec.mode.words ?? [],
      flags: [...(spec.mode.flags ?? []), ...globals],
    },
  ];
});

/** Every flag with a value a script completes, once each. */
export const VALUED: readonly CompFlag[] = [
  ...VISIBLE,
  ...MODE_WORDS.flatMap((mode) => mode.flags),
].filter(
  (spec, index, all) =>
    spec.value !== undefined && all.findIndex((entry) => entry.flag === spec.flag) === index,
);

/** The flags whose value is the next word (not `--flag=value` only). */
export const SPACED: readonly string[] = VALUED.filter((spec) => spec.optional !== true).map(
  (spec) => spec.flag,
);

/** The flags a command line may carry that say where SyPi reads from; the scripts pass them on to `--complete-values`. */
export const FORWARDED = ["--state-directory", "--workspace", "--config-file"] as const;
