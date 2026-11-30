/** One conflict block of a file: the lines of each side, with the marker labels git wrote. */
export interface Hunk {
  /** 1-based, in file order. */
  readonly number: number;
  /** 0-based index of the `<<<<<<<` line and of the `>>>>>>>` line in `Parsed.lines`. */
  readonly from: number;
  readonly to: number;
  readonly oursLabel: string;
  readonly theirsLabel: string;
  readonly baseLabel: string;
  /** Lines as in the file (a CRLF file keeps its `\r`); `plain` strips it for display. */
  readonly ours: readonly string[];
  readonly theirs: readonly string[];
  /** Only with `merge.conflictStyle` diff3 or zdiff3. */
  readonly base: readonly string[] | undefined;
}
export interface Parsed {
  /** The file split at `\n`; joining with `\n` gives the text back exactly. */
  readonly lines: readonly string[];
  readonly hunks: readonly Hunk[];
  readonly crlf: boolean;
}
export type Choice = "ours" | "theirs" | "both" | "both-theirs-first" | "text";
export const CHOICES: readonly Choice[] = ["ours", "theirs", "both", "both-theirs-first", "text"];

export const plain = (line: string): string => line.replace(/\r$/u, "");
const OPEN = /^(<{7,})(?: (.*?))?\r?$/u;
const ANY = /^(?:<{7,}|>{7,})(?: .*?)?\r?$/mu;

/** Throws a sentence when the markers are not well formed: nested, unterminated or out of order. */
export function parse(text: string): Parsed {
  const lines = text.split("\n");
  const hunks: Hunk[] = [];
  for (let at = 0; at < lines.length; at++) {
    const open = OPEN.exec(lines[at] ?? "");
    if (!open) continue;
    const size = (open[1] ?? "").length;
    const mark = (char: string) => new RegExp(`^${char}{${size}}(?: (.*?))?\\r?$`, "u");
    const [base, middle, close] = [mark("\\|"), mark("="), mark(">")];
    // Section 0 is ours, 1 the optional base, 2 theirs.
    const sections: string[][] = [[], [], []];
    const labels = [open[2] ?? "", "", ""];
    let section = 0;
    let end = -1;
    let hasBase = false;
    for (let next = at + 1; next < lines.length && end < 0; next++) {
      const line = lines[next] ?? "";
      if (OPEN.test(line))
        throw new Error(`Conflict markers are nested at line ${next + 1}; fix this file by hand.`);
      const [divider, split, stop] = [base.exec(line), middle.exec(line), close.exec(line)];
      if (divider && section === 0) {
        [section, hasBase, labels[1]] = [1, true, divider[1] ?? ""];
      } else if (split && section < 2) section = 2;
      else if (stop && section === 2) {
        end = next;
        labels[2] = stop[1] ?? "";
      } else if (stop)
        throw new Error(`The conflict at line ${at + 1} is malformed; fix it by hand.`);
      else sections[section]?.push(line);
    }
    if (end < 0)
      throw new Error(`The conflict at line ${at + 1} has no closing marker; fix it by hand.`);
    hunks.push({
      number: hunks.length + 1,
      from: at,
      to: end,
      oursLabel: labels[0] ?? "",
      theirsLabel: labels[2] ?? "",
      baseLabel: labels[1] ?? "",
      ours: sections[0] ?? [],
      theirs: sections[2] ?? [],
      base: hasBase ? sections[1] : undefined,
    });
    at = end;
  }
  return { lines, hunks, crlf: text.includes("\r\n") };
}

/** Whether `text` still holds conflict markers, well formed or not. */
export const hasMarkers = (text: string): boolean => ANY.test(text);

/** The lines a resolution leaves in place of one hunk; `text` is what the person typed, with `\n` breaks. */
export function pick(hunk: Hunk, choice: Choice, text: string | undefined, crlf: boolean) {
  if (choice === "ours") return hunk.ours;
  if (choice === "theirs") return hunk.theirs;
  if (choice === "both") return [...hunk.ours, ...hunk.theirs];
  if (choice === "both-theirs-first") return [...hunk.theirs, ...hunk.ours];
  if (!text) return [];
  return text
    .replace(/\r?\n$/u, "")
    .split(/\r?\n/u)
    .map((line) => (crlf ? `${line}\r` : line));
}
