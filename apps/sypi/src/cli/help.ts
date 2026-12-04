import { FLAGS, SECTIONS, type FlagSpec } from "./table.ts";

/** `-h, --help[=flag]`, `--model <model>`, `--continue[=id]`. */
export function flagLabel(spec: FlagSpec): string {
  const value =
    spec.value === undefined
      ? ""
      : spec.optional === true
        ? `[=${spec.value}]`
        : ` <${spec.value}>`;
  return `${spec.short === undefined ? "    " : `${spec.short}, `}${spec.flag}${value}`;
}

/** The text of `sypi --help`, built from the command-line table; `topic` names one flag to explain. */
export function helpText(version: string, topic?: string): string {
  const one = FLAGS.find((spec) => spec.flag === `--${topic?.replace(/^--/u, "")}`);
  if (one !== undefined) {
    return [flagLabel(one).trim(), one.summary, one.detail, ...(one.mode?.usage ?? [])]
      .filter((line) => line !== undefined)
      .join("\n");
  }
  const rows = (id: string) =>
    FLAGS.filter((spec) => spec.section === id && spec.hidden !== true).map(
      (spec): [string, string] => [flagLabel(spec), spec.summary],
    );
  const width = Math.max(...FLAGS.map((spec) => flagLabel(spec).length));
  return [
    `sypi ${version}`,
    "usage: sypi [flags] [prompt words]",
    ...SECTIONS.map(
      ({ id, title }) =>
        `${title}:\n${rows(id)
          .map(([label, text]) => `  ${label.padEnd(width)}  ${text}`)
          .join("\n")}`,
    ),
  ].join("\n\n");
}
