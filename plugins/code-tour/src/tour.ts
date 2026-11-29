import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { TourError } from "./host.ts";

export interface Step {
  /** A file of the workspace, relative to it. */
  readonly file: string;
  /** First and last highlighted line, 1-based. */
  readonly line: number;
  readonly endLine: number;
  readonly title: string;
  /** Markdown. */
  readonly note: string;
}
export interface Tour {
  readonly title: string;
  readonly description: string;
  readonly steps: readonly Step[];
}

export const MAX_STEPS = 40;
/** The most one approved `workspace.write` holds. */
export const WRITE_LIMIT = 24 * 1024;
const READ_LIMIT = 1_048_576;
const MAX_TOURS = 100;

const bad = (what: string): never => {
  throw new TourError(what);
};
const record = (value: unknown, what: string): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return bad(`${what} must be an object.`);
  return value as Record<string, unknown>;
};
const only = (item: Record<string, unknown>, keys: readonly string[], what: string) => {
  for (const key of Object.keys(item))
    if (!keys.includes(key)) bad(`${what} has unknown “${key}”.`);
};
const line = (value: unknown, what: string, max: number, min = 1): string => {
  if (typeof value !== "string" || value.trim().length < min || value.length > max)
    return bad(`${what} must be ${min === 0 ? "at most" : "1 to"} ${max} characters.`);
  if (/[\r\n]/u.test(value) || value.includes("\0")) return bad(`${what} must be on one line.`);
  return value.trim();
};

/** One step from JSON (a tour file or the tool's arguments); throws a TourError naming the field. */
export function parseStep(value: unknown, at: number): Step {
  const what = `steps[${at}]`;
  const item = record(value, what);
  only(item, ["file", "line", "endLine", "title", "note"], what);
  const file = line(item["file"], `${what}.file`, 400);
  if (isAbsolute(file) || file.split(/[\\/]/u).includes(".."))
    bad(`${what}.file must be a path inside the workspace.`);
  const from = item["line"];
  if (typeof from !== "number" || !Number.isSafeInteger(from) || from < 1 || from > 10_000_000)
    bad(`${what}.line must be a whole number from 1.`);
  const to = item["endLine"] ?? from;
  if (
    typeof to !== "number" ||
    !Number.isSafeInteger(to) ||
    to < (from as number) ||
    to > 10_000_000
  )
    bad(`${what}.endLine must be a whole number not before line.`);
  const note = item["note"] ?? "";
  if (typeof note !== "string" || note.length > 4000 || note.includes("\0"))
    bad(`${what}.note must be text of at most 4000 characters.`);
  return {
    file,
    line: from as number,
    endLine: to as number,
    title: line(item["title"], `${what}.title`, 120),
    note: note as string,
  };
}

/** A whole tour from JSON; throws a TourError naming the field that is wrong. */
export function parseTour(value: unknown): Tour {
  const item = record(value, "A tour");
  only(item, ["title", "description", "steps"], "The tour");
  const steps = item["steps"];
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_STEPS)
    bad(`steps must be a list of 1 to ${MAX_STEPS} steps.`);
  const description = item["description"] ?? "";
  if (typeof description !== "string" || description.length > 600)
    bad("description must be text of at most 600 characters.");
  return {
    title: line(item["title"], "title", 120),
    description: description as string,
    steps: (steps as unknown[]).map(parseStep),
  };
}

/** The tour as the file stores it: `endLine` only where the range has more than one line. */
export const encode = (tour: Tour): string =>
  `${JSON.stringify(
    {
      title: tour.title,
      ...(tour.description === "" ? {} : { description: tour.description }),
      steps: tour.steps.map((step) => ({
        file: step.file,
        line: step.line,
        ...(step.endLine > step.line ? { endLine: step.endLine } : {}),
        title: step.title,
        ...(step.note === "" ? {} : { note: step.note }),
      })),
    },
    null,
    2,
  )}\n`;

/** A tour's file name stem: lower case letters, digits and dashes. */
export const idOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/\.json$/u, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48)
    .replace(/-+$/u, "");

export interface FileText {
  readonly text: string;
  /** SHA-256 of the file when it was read whole, as `workspace.write` expects. */
  readonly digest: string;
}

/** The text of a regular file that really lies inside the workspace; throws a TourError otherwise. */
export function readInside(workspace: string, label: string): FileText {
  let real: string;
  try {
    real = realpathSync(resolve(workspace, label));
  } catch {
    return bad(`Nothing at ${label} in the workspace.`);
  }
  const inside = relative(realpathSync(workspace), real);
  if (inside.startsWith("..") || isAbsolute(inside))
    bad("Only files inside the workspace can be used.");
  const info = statSync(real);
  if (!info.isFile()) bad(`${label} is not a regular file.`);
  const fd = openSync(real, "r");
  const buffer = Buffer.alloc(Math.min(info.size, READ_LIMIT));
  try {
    readSync(fd, buffer, 0, buffer.length, 0);
  } finally {
    closeSync(fd);
  }
  return {
    text: buffer.toString("utf8"),
    digest: info.size > buffer.length ? "" : createHash("sha256").update(buffer).digest("hex"),
  };
}

export interface Checked {
  /** Why the step no longer points at code; empty when it does. */
  readonly stale: string;
  /** The file's lines (empty when the file is missing). */
  readonly lines: readonly string[];
}

/** Reads the step's file and says whether its lines still exist. */
export function checkStep(workspace: string, step: Step): Checked {
  let lines: string[];
  try {
    lines = readInside(workspace, step.file).text.split(/\r\n|\n|\r/u);
  } catch (error) {
    if (error instanceof TourError) return { stale: error.message, lines: [] };
    throw error;
  }
  if (lines.at(-1) === "") lines.pop();
  if (step.line > lines.length)
    return {
      stale: `${step.file} has ${lines.length} lines; the step starts at line ${step.line}.`,
      lines,
    };
  if (step.endLine > lines.length)
    return {
      stale: `${step.file} has ${lines.length} lines; the step runs to line ${step.endLine}.`,
      lines,
    };
  return { stale: "", lines };
}

export interface Excerpt {
  /** Numbered lines, the highlighted ones marked with ▌. */
  readonly text: string;
  /** Highlighted lines left out because the range is longer than the excerpt. */
  readonly hidden: number;
}

const LINE_CHARS = 200;

/** The step's range plus context, at most `max` lines, as a gutter and the code. */
export function excerpt(
  lines: readonly string[],
  step: Step,
  max: number,
  context: number,
): Excerpt {
  const last = Math.min(step.endLine, lines.length);
  const shownEnd = Math.min(last, step.line + max - 1);
  const spare = max - (shownEnd - step.line + 1);
  const before = Math.min(context, step.line - 1, Math.floor(spare / 2));
  const after = Math.min(context, lines.length - shownEnd, spare - before);
  const from = step.line - before;
  const to = shownEnd + after;
  const width = String(to).length;
  const rows: string[] = [];
  for (let n = from; n <= to; n++) {
    const mark = n >= step.line && n <= last ? "▌" : " ";
    const code = lines[n - 1] ?? "";
    rows.push(
      `${mark} ${String(n).padStart(width)} │ ${code.length > LINE_CHARS ? `${code.slice(0, LINE_CHARS - 1)}…` : code}`,
    );
  }
  return { text: rows.join("\n"), hidden: last - shownEnd };
}

/** The language a code node highlights a file as, from its extension. */
export const languageOf = (file: string): string =>
  /\.([A-Za-z0-9]+)$/u.exec(file)?.[1]?.toLowerCase() ?? "text";

export interface Listed {
  readonly id: string;
  readonly tour?: Tour;
  readonly error?: string;
}

/** The tour files of the folder, by name; a file that is not a valid tour comes back with its error. */
export function listTours(workspace: string, folder: string): Listed[] {
  let names: string[];
  try {
    names = readdirSync(join(realpathSync(workspace), folder))
      .filter((name) => name.endsWith(".json"))
      .toSorted()
      .slice(0, MAX_TOURS);
  } catch {
    return [];
  }
  return names.map((name) => {
    const id = name.slice(0, -5);
    try {
      return { id, tour: parseTour(JSON.parse(readInside(workspace, `${folder}/${name}`).text)) };
    } catch (error) {
      return {
        id,
        error: error instanceof SyntaxError ? "Not valid JSON." : (error as Error).message,
      };
    }
  });
}

/** A tour by file stem with the digest of its file, or a TourError. */
export function loadTour(
  workspace: string,
  folder: string,
  id: string,
): { tour: Tour; digest: string } {
  const file = readInside(workspace, `${folder}/${id}.json`);
  try {
    return { tour: parseTour(JSON.parse(file.text)), digest: file.digest };
  } catch (error) {
    throw new TourError(
      `${id}.json: ${error instanceof SyntaxError ? "not valid JSON." : (error as Error).message}`,
    );
  }
}

/** The digest of a tour file that already exists, or null when it does not. */
export function digestOf(workspace: string, folder: string, id: string): string | null {
  try {
    return readInside(workspace, `${folder}/${id}.json`).digest;
  } catch {
    return null;
  }
}
