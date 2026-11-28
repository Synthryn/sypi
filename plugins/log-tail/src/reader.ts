import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { Configuration } from "./config.ts";
import { readEnd } from "./follow.ts";
import { globOf, matcher } from "./lines.ts";
import { blank, Refusal, type Result } from "./result.ts";
import { Tail, type Line, type Tails } from "./tails.ts";

/** What the model may ask tail.read for. */
export interface ReadAsk {
  readonly source?: string;
  readonly lines?: number;
  readonly filter?: string;
}

/** A file the model may read: inside the workspace, a log by its name or its folder. */
function readable(path: string, workspace: string, config: Configuration): string {
  const target = resolve(workspace, path);
  let real: string;
  try {
    real = realpathSync(target);
    if (!statSync(real).isFile()) throw new Error("not a file");
  } catch {
    throw new Refusal(`${path} is not a file in the workspace. Name a log file or a running tail.`);
  }
  const inside = relative(realpathSync(workspace), real);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new Refusal(`${path} is outside the workspace; only files inside it can be read.`);
  const named = config.readNames.some((glob) => globOf(glob).test(basename(real)));
  const folder = inside
    .split(sep)
    .slice(0, -1)
    .some((part) => config.readFolders.includes(part));
  if (!named && !folder)
    throw new Refusal(
      `${path} does not look like a log: the readNames and readFolders settings say which files may be read.`,
    );
  return real;
}

/** The text of the lines, newest last, as many from the end as the budget holds. */
function listing(lines: readonly Line[], numbered: boolean, budget: number) {
  const rows = lines.map((line) => `${numbered ? `[${line.n}] ` : ""}${line.text}`);
  let used = 0;
  let from = rows.length;
  while (from > 0 && used + (rows[from - 1]?.length ?? 0) + 1 <= budget) {
    used += (rows[from - 1]?.length ?? 0) + 1;
    from--;
  }
  return { text: rows.slice(from).join("\n"), shown: rows.length - from };
}

/** tail.read: the last lines of a running tail or a log file in the workspace, optionally only those with some text. */
export async function readTail(
  config: Configuration,
  ask: ReadAsk,
  tails: Tails,
  workspace: string,
): Promise<Result> {
  const wanted = ask.lines ?? config.readLines;
  const named = ask.source?.trim();
  const tail =
    named === undefined || named === ""
      ? tails.list().findLast((item) => !item.ended)
      : tails.find(named);
  let source: Tail;
  let cut = false;
  if (tail) source = tail;
  else if (named === undefined || named === "")
    throw new Refusal("No tail is running. Name a log file in the workspace as `source`.");
  else {
    const path = readable(named, workspace, config);
    const { lines, truncated } = await readEnd(path, config.readBytes);
    // A scratch tail runs the lines through the same level and secret handling as a followed one.
    source = new Tail(
      "-",
      named,
      "file",
      path,
      [named],
      { ...config, bufferLines: Infinity },
      () => undefined,
    );
    for (const line of lines) source.add(line, named);
    cut = truncated;
  }
  const test = matcher({ text: ask.filter ?? "", regex: false });
  const matching = source.lines.filter((line) => test(line.text));
  const picked = matching.slice(-wanted);
  const { text, shown } = listing(picked, tail !== undefined, config.outputBytes);
  const label = tail ? `${source.id} ${source.label}` : source.label;
  return blank({
    source: label,
    text,
    matched: matching.length,
    truncated: matching.length > shown || cut,
    summary:
      shown === 0
        ? `No lines${ask.filter ? ` containing "${ask.filter}"` : ""} in ${label}.`
        : `The last ${shown} of ${matching.length} lines${ask.filter ? ` containing "${ask.filter}"` : ""} in ${label}${cut ? " (only the end of the file was read)" : ""}.`,
  });
}
