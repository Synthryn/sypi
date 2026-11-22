import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

/** A saved prompt: `<name>.md` in a prompts folder, optional `description` front matter. */
export interface PromptTemplate {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly path: string;
  readonly source: "global" | "project";
}

/** Names a template file may have: no separators, so a name never leaves its folder. */
export const TEMPLATE_NAME = /^[\w][\w.-]*$/u;

const PLACEHOLDER = /\$(ARGUMENTS|@|[1-9]\d*)/gu;

/** Splits off `---` front matter; only its `description:` line is read. */
export function parseTemplate(text: string): { description: string; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u.exec(text);
  const body = match === null ? text : text.slice(match[0].length);
  const front = /^description:\s*(.*)$/mu.exec(match?.[1] ?? "")?.[1]?.trim() ?? "";
  const description =
    front !== "" ? front : (body.split("\n").find((line) => line.trim() !== "") ?? "");
  return { description: description.trim(), body };
}

/** Arguments as a shell would split them: whitespace separates, quotes group. */
export function splitArguments(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? "",
  );
}

export const hasPlaceholders = (body: string): boolean => new RegExp(PLACEHOLDER).test(body);

/**
 * `$1`, `$2`... take the arguments in order, `$ARGUMENTS` and `$@` all of them; a template without
 * placeholders gets the arguments appended after a blank line.
 */
export function expandTemplate(body: string, args: readonly string[]): string {
  const all = args.join(" ");
  if (!hasPlaceholders(body)) return all === "" ? body.trimEnd() : `${body.trimEnd()}\n\n${all}`;
  return body
    .replace(PLACEHOLDER, (_, name: string) =>
      name === "ARGUMENTS" || name === "@" ? all : (args[Number(name) - 1] ?? ""),
    )
    .trimEnd();
}

/** Every `*.md` in the folders, sorted by name; a folder that does not exist holds none. */
export async function loadTemplates(
  folders: readonly { readonly path: string; readonly source: PromptTemplate["source"] }[],
): Promise<PromptTemplate[]> {
  const found = await Promise.all(
    folders.map(async ({ path, source }) => {
      const names = await readdir(path).catch(() => [] as string[]);
      const files = names.filter(
        (name) => name.endsWith(".md") && TEMPLATE_NAME.test(basename(name, ".md")),
      );
      return Promise.all(
        files.map(async (file) => {
          const full = join(path, file);
          const { description, body } = parseTemplate(await readFile(full, "utf8"));
          return { name: basename(file, ".md"), description, body, path: full, source };
        }),
      );
    }),
  );
  return found.flat().toSorted((a, b) => a.name.localeCompare(b.name));
}

/** The template a name means: the project's one wins over a global one of the same name. */
export const findTemplate = (
  templates: readonly PromptTemplate[],
  name: string,
): PromptTemplate | undefined =>
  templates.find((t) => t.name === name && t.source === "project") ??
  templates.find((t) => t.name === name);
