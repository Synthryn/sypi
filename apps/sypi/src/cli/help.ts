import { distance } from "./parse.ts";
import { FLAGS, SECTIONS, type FlagSpec } from "./table.ts";
import { UsageError } from "./usage.ts";

export interface HelpLook {
  /** Columns to wrap to. */
  readonly width: number;
  /** Bold headings, accent flags, dim defaults. */
  readonly color: boolean;
}

/** The look for this process: its terminal width, colour only on a terminal and never under NO_COLOR. */
export function lookOfProcess(): HelpLook {
  const columns = process.stdout.columns;
  return {
    width: typeof columns === "number" && columns > 0 ? columns : 80,
    color: process.stdout.isTTY && process.env["NO_COLOR"] === undefined,
  };
}

const USAGE_LINES = [
  "sypi [flags] [prompt...]",
  "sypi --print [flags] [prompt...]",
  "sypi --mode ndjson [flags]",
];

/** A command line that is run exactly as written; `pipe` is what the shell feeds it. */
export interface Example {
  readonly pipe?: string;
  readonly argv: readonly string[];
  readonly note: string;
}

export const EXAMPLES: readonly Example[] = [
  { argv: ["fix", "the", "failing", "test"], note: "Start a session with a prompt." },
  {
    pipe: "git diff",
    argv: ["--print", "review", "this", "change"],
    note: "One answer on stdout, no UI; the piped text joins the prompt.",
  },
  { argv: ["--continue"], note: "Pick up this workspace's last session." },
  {
    argv: ["--model", "fast", "--effort", "high", "refactor", "the", "parser"],
    note: "Choose the model by role and how hard it thinks.",
  },
  { argv: ["--private", "--offline"], note: "Leave nothing behind and stay off the network." },
  { argv: ["--config", "set", "session.private", "true"], note: "Change a saved setting." },
  { argv: ["--completions", "zsh", "--install"], note: "Install shell completions." },
  { argv: ["--gc", "--apply"], note: "Delete stored files and old sessions past their keep time." },
  { argv: ["--", "--literal", "dash", "prompt"], note: "A prompt that starts with dashes." },
];

/** What a help line needs of a flag; a table flag and a mode's own flag both fit. */
type Described = Pick<
  FlagSpec,
  | "flag"
  | "short"
  | "alias"
  | "value"
  | "optional"
  | "negatable"
  | "summary"
  | "headless"
  | "default"
  | "setting"
>;

/** The flags only this mode takes, then the table flags it accepts. */
export function modeFlags(spec: FlagSpec): Described[] {
  const mode = spec.mode;
  if (mode === undefined) return [];
  const globals = (mode.globals ?? []).flatMap((name) =>
    FLAGS.filter((flag) => flag.flag === name),
  );
  return [...(mode.flags ?? []), ...globals];
}

/** `-h, --help[=flag]`, `--model <model>`, `--[no-]private`. */
export function flagLabel(spec: Described): string {
  const value =
    spec.value === undefined
      ? ""
      : spec.optional === true
        ? `[=${spec.value}]`
        : ` <${spec.value}>`;
  const name = spec.negatable === true ? `--[no-]${spec.flag.slice(2)}` : spec.flag;
  const alias = spec.alias === undefined ? "" : `, ${spec.alias}`;
  return `${spec.short === undefined ? "" : `${spec.short}, `}${name}${alias}${value}`;
}

/** Breaks `text` at spaces into lines of at most `width` columns; a word longer than that is cut. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    let rest = word;
    while (rest.length > width) {
      if (line !== "") lines.push(line);
      lines.push(rest.slice(0, width));
      rest = rest.slice(width);
      line = "";
    }
    if (line === "") line = rest;
    else if (line.length + 1 + rest.length <= width) line += ` ${rest}`;
    else {
      lines.push(line);
      line = rest;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

type Style = "bold" | "flag" | "dim";
const CODES: Record<Style, string> = { bold: "1", flag: "36", dim: "2" };

class Page {
  readonly lines: string[] = [];
  readonly look: HelpLook;
  constructor(look: HelpLook) {
    this.look = look;
  }

  paint(style: Style, text: string): string {
    return this.look.color ? `\u001b[${CODES[style]}m${text}\u001b[0m` : text;
  }

  blank(): void {
    if (this.lines.length > 0 && this.lines.at(-1) !== "") this.lines.push("");
  }

  heading(text: string): void {
    this.blank();
    this.lines.push(this.paint("bold", text));
  }

  /** Wrapped text; continuation lines are indented `hang` further. */
  text(text: string, indent: number, hang = 0, style?: Style): void {
    const width = this.look.width - indent;
    const [first = "", ...more] = wrap(text, width);
    const rest = wrap(more.join(" "), width - hang);
    [first, ...rest.map((line) => `${" ".repeat(hang)}${line}`)].forEach((line) => {
      const padded = `${" ".repeat(indent)}${line}`;
      this.lines.push(
        style === undefined ? padded : `${" ".repeat(indent)}${this.paint(style, line)}`,
      );
    });
  }

  /** Usage lines wrapped with a hanging indent so a long one stays readable. */
  usage(lines: readonly string[]): void {
    for (const line of lines) this.text(line, 2, 4);
  }

  /** One flag: label, then summary on the same line when it fits, else beneath; default and setting dim below. */
  flag(spec: Described, column: number, indent = 0): void {
    const label = `${" ".repeat(indent)}${flagLabel(spec)}`;
    const summary = spec.headless === true ? `${spec.summary} (with --print)` : spec.summary;
    const room = this.look.width - 2 - column - 2;
    if (room >= 24 && label.length <= column) {
      const [first = "", ...more] = wrap(summary, room);
      this.lines.push(
        `  ${this.paint("flag", label)}${" ".repeat(column - label.length + 2)}${first}`,
      );
      for (const line of more) this.lines.push(`${" ".repeat(column + 4)}${line}`);
      this.meta(spec, column + 4);
      return;
    }
    this.lines.push(`  ${this.paint("flag", label)}`);
    this.text(summary, 6);
    this.meta(spec, 6);
  }

  meta(spec: Described, indent: number): void {
    const parts = [
      ...(spec.default === undefined ? [] : [`default: ${spec.default}`]),
      ...(spec.setting === undefined ? [] : [`setting: ${spec.setting}`]),
    ];
    if (parts.length > 0) this.text(parts.join(", "), indent, 0, "dim");
  }

  toString(): string {
    return this.lines.join("\n");
  }
}

const visible = (id: string): FlagSpec[] =>
  FLAGS.filter((spec) => spec.section === id && spec.hidden !== true);

/** Width of the label column: the longest label that still leaves room for a description, at most 30. */
const columnOf = (specs: readonly Described[], width: number, indent = 0): number =>
  Math.min(
    30,
    Math.max(...specs.map((spec) => indent + flagLabel(spec).length)),
    Math.max(0, width - 30),
  );

function section(page: Page, id: string, column: number): void {
  const found = SECTIONS.find((entry) => entry.id === id);
  if (found === undefined) return;
  page.heading(found.title);
  page.text(found.summary, 2, 0, "dim");
  for (const spec of visible(id)) {
    page.flag(spec, column);
    for (const own of spec.mode?.flags ?? []) page.flag(own, column, 2);
  }
}

function overview(version: string, look: HelpLook): string {
  const page = new Page(look);
  page.text(`SyPi ${version}: a coding agent for your terminal.`, 0);
  page.heading("USAGE");
  const modes = FLAGS.filter((spec) => spec.mode !== undefined && spec.hidden !== true);
  page.usage([
    ...USAGE_LINES,
    ...modes.flatMap((spec) => (spec.mode?.usage ?? []).filter((line) => line.startsWith("sypi "))),
  ]);
  const shown = FLAGS.filter((spec) => spec.hidden !== true);
  const column = Math.max(
    columnOf(shown, look.width),
    columnOf(
      shown.flatMap((spec) => spec.mode?.flags ?? []),
      look.width,
      2,
    ),
  );
  for (const { id } of SECTIONS) section(page, id, column);
  page.heading("EXAMPLES");
  for (const example of EXAMPLES) {
    page.text(
      `${example.pipe === undefined ? "" : `${example.pipe} | `}sypi ${example.argv.join(" ")}`,
      2,
      4,
    );
    page.text(example.note, 6, 0, "dim");
  }
  page.heading("MORE");
  page.text("Every flag starts with --; anything else is the prompt.", 2);
  page.text("Reference: docs/cli.md", 2);
  page.text("sypi --help=<section>   one section, e.g. --help=model", 2, 25);
  page.text("sypi --help=<flag>      one flag in full, e.g. --help=gc", 2, 25);
  return page.toString();
}

function oneFlag(spec: FlagSpec, look: HelpLook): string {
  const page = new Page(look);
  page.lines.push(page.paint("flag", flagLabel(spec)));
  page.text(spec.summary, 2);
  if (spec.headless === true) page.text("Valid only with --print or --mode.", 2);
  if (spec.detail !== undefined) {
    page.blank();
    page.text(spec.detail, 2);
  }
  page.meta(spec, 2);
  if (spec.choices !== undefined) page.text(`values: ${spec.choices.join(", ")}`, 2);
  if (spec.mode !== undefined) {
    page.heading("USAGE");
    page.usage(spec.mode.usage);
  }
  return page.toString();
}

/** What `sypi --<mode> --help` prints: the mode's summary, usage and own flags. */
export function modeHelp(spec: FlagSpec, look: HelpLook): string {
  const page = new Page(look);
  page.text(spec.summary, 0);
  if (spec.detail !== undefined) page.text(spec.detail, 0);
  page.heading("USAGE");
  page.usage(spec.mode?.usage ?? []);
  const own = modeFlags(spec);
  if (own.length > 0) {
    page.heading("FLAGS");
    const column = columnOf(own, look.width);
    for (const entry of own) page.flag(entry, column);
  }
  if (spec.mode?.words !== undefined || own.length > 0) {
    page.blank();
    page.text("--help shows this only as the first word after the mode flag.", 0, 0, "dim");
  }
  return page.toString();
}

function unknownTopic(topic: string): UsageError {
  const names = [
    ...SECTIONS.map((entry) => entry.id),
    ...FLAGS.filter((spec) => spec.hidden !== true).map((spec) => spec.flag.slice(2)),
  ];
  const name = topic.replace(/^--/u, "");
  const near = names
    .map((candidate) => ({ candidate, score: distance(name, candidate) }))
    .filter((item) => item.score <= Math.max(2, Math.floor(name.length / 4)))
    .toSorted((a, b) => a.score - b.score)[0];
  return new UsageError(
    `no help for "${topic}"${near === undefined ? "" : `; did you mean "${near.candidate}"?`}`,
    false,
  );
}

/**
 * The text of `sypi --help`, built from the command-line table. `topic` is a section id
 * (`model`), a flag (`--gc`, or `gc` when no section has that name). Throws a `UsageError` for
 * anything else.
 */
export function helpText(version: string, look: HelpLook, topic?: string): string {
  if (topic === undefined || topic === "") return overview(version, look);
  if (!topic.startsWith("--") && SECTIONS.some((entry) => entry.id === topic)) {
    const page = new Page(look);
    const specs = visible(topic);
    const own = specs.flatMap((spec) => spec.mode?.flags ?? []);
    section(page, topic, Math.max(columnOf(specs, look.width), columnOf(own, look.width, 2)));
    return page.toString();
  }
  const flag = `--${topic.replace(/^--/u, "")}`;
  const one = FLAGS.find((spec) => spec.flag === flag && spec.hidden !== true);
  if (one === undefined) throw unknownTopic(topic);
  return oneFlag(one, look);
}
