import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

/** A saved prompt: `<name>.md` in a prompts folder, optional `description` and `arguments` front matter. */
export interface PromptTemplate {
  readonly name: string;
  readonly description: string;
  /** What the command takes, as the file says it (`arguments:`); empty when it does not say. */
  readonly arguments: string;
  /** The model the prompt runs on (`model:`), as /model names it; empty runs on the session's own. */
  readonly model: string;
  /** The reasoning effort the prompt runs with (`effort:`); empty keeps the session's. */
  readonly effort: string;
  readonly body: string;
  readonly path: string;
  readonly source: "global" | "project";
  /** The other setup's folder (e.g. `.claude/commands`) the prompt was read from; absent for the user's own folders. Never written to. */
  readonly foreign?: string;
}

/** Names a template file may have: no separators, so a name never leaves its folder. */
export const TEMPLATE_NAME = /^[\w][\w.-]*$/u;

/** A file larger than this is not a prompt; it is never read into the composer. */
const MAX_BYTES = 64 * 1024;

// `$ARGUMENTS[N]` counts from 0, as Claude Code writes it; `$N` and `${@:N}` count from 1.
const PLACEHOLDER = /\$ARGUMENTS\[(\d+)\]|\$(ARGUMENTS|@|[1-9]\d*)|\$\{@:([1-9]\d*)\}/gu;

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u;

const unquote = (value: string): string => value.replace(/^(["'])(.*)\1$/u, "$2").trim();

function field(front: string, key: string): string {
  return unquote(new RegExp(`^${key}:[ \\t]*(.*)$`, "mu").exec(front)?.[1]?.trim() ?? "");
}

/** Splits off `---` front matter; only its `description:`, `arguments:`, `model:` and `effort:` lines are read, as plain text. */
export function parseTemplate(text: string): {
  description: string;
  arguments: string;
  model: string;
  effort: string;
  body: string;
} {
  const match = FRONT.exec(text);
  const body = match === null ? text : text.slice(match[0].length);
  const front = match?.[1] ?? "";
  const description =
    field(front, "description") || (body.split("\n").find((line) => line.trim() !== "") ?? "");
  return {
    description: description.trim(),
    arguments: field(front, "arguments") || field(front, "argument-hint"),
    model: field(front, "model"),
    effort: field(front, "effort"),
    body,
  };
}

/** The file text of a prompt: front matter only for what is set. */
export function serializeTemplate(parts: {
  readonly description: string;
  readonly arguments: string;
  readonly model?: string;
  readonly effort?: string;
  readonly body: string;
}): string {
  const lines = [
    ...(parts.description.trim() === "" ? [] : [`description: ${parts.description.trim()}`]),
    ...(parts.arguments.trim() === "" ? [] : [`arguments: ${parts.arguments.trim()}`]),
    ...(parts.model === undefined || parts.model === "" ? [] : [`model: ${parts.model}`]),
    ...(parts.effort === undefined || parts.effort === "" ? [] : [`effort: ${parts.effort}`]),
  ];
  const body = parts.body.endsWith("\n") ? parts.body : `${parts.body}\n`;
  return lines.length === 0 ? body : `---\n${lines.join("\n")}\n---\n${body}`;
}

export const hasPlaceholders = (body: string): boolean => new RegExp(PLACEHOLDER).test(body);

/** What the command takes: the file's `arguments`, else the placeholders its text uses (`$1 $2`, `$ARGUMENTS`). */
export function argumentHint(template: Pick<PromptTemplate, "arguments" | "body">): string {
  if (template.arguments !== "") return template.arguments;
  const used = [...template.body.matchAll(new RegExp(PLACEHOLDER))];
  const positions = used.map((m) => (m[1] === undefined ? Number(m[2] ?? m[3]) : Number(m[1]) + 1));
  const numbered = [...new Set(positions.filter((n) => !Number.isNaN(n)))].toSorted(
    (a, b) => a - b,
  );
  const rest = used.some((m) => m[2] === "ARGUMENTS" || m[2] === "@" || m[3] !== undefined);
  return [...numbered.map((n) => `$${n}`), ...(rest ? ["$ARGUMENTS"] : [])].join(" ");
}

/**
 * `$1`, `$2`... take the arguments in order, `$ARGUMENTS` and `$@` all of them, `${@:N}` from the
 * Nth on; a template without placeholders gets the arguments appended after a blank line.
 */
export function expandTemplate(body: string, args: readonly string[]): string {
  const all = args.join(" ");
  if (!hasPlaceholders(body)) return all === "" ? body.trimEnd() : `${body.trimEnd()}\n\n${all}`;
  return body
    .replace(
      PLACEHOLDER,
      (_, index: string | undefined, name: string | undefined, from: string | undefined) =>
        index !== undefined
          ? (args[Number(index)] ?? "")
          : from !== undefined
            ? args.slice(Number(from) - 1).join(" ")
            : name === "ARGUMENTS" || name === "@"
              ? all
              : (args[Number(name) - 1] ?? ""),
    )
    .trimEnd();
}

/** Sub-folders this deep are read too; other tools group commands in them. */
const FOLDER_DEPTH = 3;

/** The `*.md` files under `dir`, shallowest first. Links are not followed. */
async function templateFiles(dir: string, depth = 0): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const below =
    depth < FOLDER_DEPTH
      ? entries.filter(
          (e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules",
        )
      : [];
  return [
    ...entries
      .filter(
        (e) => e.isFile() && e.name.endsWith(".md") && TEMPLATE_NAME.test(basename(e.name, ".md")),
      )
      .map((e) => join(dir, e.name)),
    ...(await Promise.all(below.map((e) => templateFiles(join(dir, e.name), depth + 1)))).flat(),
  ];
}

/** Every regular `*.md` in the folders and their sub-folders, sorted by name; a folder that does not exist holds none, a file that cannot be read is reported and left out. */
export async function loadTemplates(
  folders: readonly {
    readonly path: string;
    readonly source: PromptTemplate["source"];
    readonly foreign?: string;
  }[],
  unreadable?: (path: string, reason: string) => void,
): Promise<PromptTemplate[]> {
  const found = await Promise.all(
    folders.map(async ({ path, source, foreign }) => {
      const read = await Promise.all(
        (await templateFiles(path)).map(async (full) => {
          const text = await readFile(full, "utf8").catch((error: NodeJS.ErrnoException) => {
            // Deleted since the folder was read: nothing to report.
            if (error.code !== "ENOENT") unreadable?.(full, error.message);
            return undefined;
          });
          if (text === undefined || text.length > MAX_BYTES) return undefined;
          return {
            name: basename(full, ".md"),
            ...parseTemplate(text),
            path: full,
            source,
            ...(foreign === undefined ? {} : { foreign }),
          };
        }),
      );
      return read.filter((t) => t !== undefined);
    }),
  );
  return found.flat().toSorted((a, b) => a.name.localeCompare(b.name));
}

const rank = (t: PromptTemplate): number =>
  (t.foreign === undefined ? 0 : 2) + (t.source === "project" ? 0 : 1);

/** The template a name means: the user's own project prompt, then their own global one, then one read from another setup's folder. */
export const findTemplate = (
  templates: readonly PromptTemplate[],
  name: string,
): PromptTemplate | undefined =>
  templates
    .filter((t) => t.name === name)
    .reduce<PromptTemplate | undefined>(
      (best, t) => (best === undefined || rank(t) < rank(best) ? t : best),
      undefined,
    );
