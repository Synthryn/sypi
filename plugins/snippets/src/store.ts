import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { FOLDER, NAME } from "./config.ts";

export interface Snippet {
  readonly folder: string;
  readonly name: string;
  readonly tags: readonly string[];
  readonly description: string;
  /** Language for the preview; empty reads the text as prose. */
  readonly language: string;
  readonly body: string;
  /** When the file last changed. */
  readonly updated: number;
}
/** What a person or a tool gives to keep. */
export type Draft = Omit<Snippet, "updated">;

export class StoreError extends Error {}

export const LIMITS = { snippets: 500, body: 12_000, tags: 12 };
const TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,23}$/u;

export const refOf = (snippet: Pick<Snippet, "folder" | "name">) =>
  snippet.folder === "" ? snippet.name : `${snippet.folder}/${snippet.name}`;

/** Tags from a comma list or an array, checked and without repeats. */
export function tagsOf(given: readonly string[] | string): string[] {
  const list = (typeof given === "string" ? given.split(",") : given)
    .map((tag) => tag.trim().replace(/^#/u, ""))
    .filter((tag) => tag !== "");
  for (const tag of list)
    if (!TAG.test(tag))
      throw new StoreError(
        `Tag “${tag}” is not allowed: use letters, digits, dot, dash, underscore.`,
      );
  const unique = [...new Set(list)];
  if (unique.length > LIMITS.tags) throw new StoreError(`At most ${LIMITS.tags} tags per snippet.`);
  return unique;
}

/** Checks a draft's names and sizes; the error says what to change. */
export function check(draft: Draft): void {
  if (!NAME.test(draft.name))
    throw new StoreError(
      `Name “${draft.name}” is not allowed: up to 48 letters, digits, spaces, dots, dashes or underscores.`,
    );
  if (draft.folder !== "" && !FOLDER.test(draft.folder))
    throw new StoreError(
      `Folder “${draft.folder}” is not allowed: up to three levels such as work/prompts, same characters as names.`,
    );
  if (draft.body.trim() === "") throw new StoreError("A snippet needs some text.");
  if (draft.body.includes("\0")) throw new StoreError("A snippet cannot contain a NUL character.");
  if (Buffer.byteLength(draft.body) > LIMITS.body)
    throw new StoreError(`A snippet is at most ${LIMITS.body} bytes.`);
}

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim().slice(0, 300);

/** A snippet as a markdown file: a small header, then the text as written. */
export function serialize(snippet: Draft, withName = false): string {
  const head = [
    ...(withName
      ? [`name: ${snippet.name}`, ...(snippet.folder ? [`folder: ${snippet.folder}`] : [])]
      : []),
    ...(snippet.description ? [`description: ${oneLine(snippet.description)}`] : []),
    ...(snippet.tags.length > 0 ? [`tags: ${snippet.tags.join(", ")}`] : []),
    ...(snippet.language ? [`language: ${snippet.language}`] : []),
  ];
  return `---\n${head.join("\n")}${head.length > 0 ? "\n" : ""}---\n${snippet.body}${snippet.body.endsWith("\n") ? "" : "\n"}`;
}

interface Parsed {
  readonly fields: Readonly<Record<string, string>>;
  readonly body: string;
}
/** The header fields and the body of one markdown file; a file with no header is all body. */
function parse(text: string): Parsed {
  const match = /^---\r?\n((?:[A-Za-z]+:[^\n]*\n)*)---\r?\n/u.exec(text);
  if (match === null) return { fields: {}, body: text };
  const fields: Record<string, string> = {};
  for (const line of (match[1] as string).split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { fields, body: text.slice(match[0].length) };
}
const withoutFinalNewline = (body: string) => body.replace(/\r?\n$/u, "");

function draftOf(parsed: Parsed, fallbackName: string, fallbackFolder: string): Draft {
  const { fields } = parsed;
  return {
    name: fields["name"] ?? fallbackName,
    folder: fields["folder"] ?? fallbackFolder,
    tags: tagsOf(fields["tags"] ?? ""),
    description: fields["description"] ?? "",
    language: fields["language"] ?? "",
    body: withoutFinalNewline(parsed.body),
  };
}

/** Snippets in a markdown file: one with or without a header, or a bundle of headed snippets that each name themselves. */
export function parseFile(text: string, fileName: string): Draft[] {
  const starts = [...text.matchAll(/^---\nname:[^\n]*\n/gmu)].map((match) => match.index);
  if (starts.length === 0) return [draftOf(parse(text), fileName.replace(/\.md$/iu, ""), "")];
  return starts.map((at, index) => draftOf(parse(text.slice(at, starts[index + 1])), "", ""));
}

/** Snippets as files in a folder tree: `<root>/<folder>/<name>.md`. */
export class Store {
  constructor(private readonly root: string) {
    mkdirSync(root, { recursive: true });
  }

  private path(snippet: Pick<Snippet, "folder" | "name">) {
    return join(this.root, snippet.folder, `${snippet.name}.md`);
  }

  /** Every snippet; a file that cannot be read as one is skipped and named in `problems`. */
  all(): { snippets: Snippet[]; problems: string[] } {
    const snippets: Snippet[] = [];
    const problems: string[] = [];
    const walk = (folder: string) => {
      for (const entry of readdirSync(join(this.root, folder), { withFileTypes: true })) {
        const inside = folder === "" ? entry.name : `${folder}/${entry.name}`;
        if (entry.isDirectory() && folder.split("/").length < 3 && FOLDER.test(inside))
          walk(inside);
        else if (entry.isFile() && entry.name.endsWith(".md")) {
          const name = entry.name.slice(0, -3);
          try {
            if (!NAME.test(name)) throw new StoreError("name not allowed");
            const file = join(this.root, inside);
            const draft = draftOf(parse(readFileSync(file, "utf8")), name, folder);
            snippets.push({ ...draft, name, folder, updated: statSync(file).mtimeMs });
          } catch {
            problems.push(inside);
          }
        }
      }
    };
    walk("");
    return { snippets: snippets.slice(0, LIMITS.snippets), problems };
  }

  find(ref: string): Snippet | undefined {
    const wanted = ref.trim().toLowerCase();
    return this.all().snippets.find((snippet) => refOf(snippet).toLowerCase() === wanted);
  }

  /** Keeps a snippet; `replaces` is the ref it renames or edits. A name already taken is refused. */
  save(draft: Draft, replaces?: string): "created" | "updated" {
    check(draft);
    const { snippets } = this.all();
    const own = (replaces ?? refOf(draft)).toLowerCase();
    const clash = snippets.find(
      (known) =>
        refOf(known).toLowerCase() === refOf(draft).toLowerCase() &&
        refOf(known).toLowerCase() !== own,
    );
    if (clash) throw new StoreError(`There is already a snippet “${refOf(clash)}”.`);
    const exists = snippets.some((known) => refOf(known).toLowerCase() === own);
    if (!exists && snippets.length >= LIMITS.snippets)
      throw new StoreError(`At most ${LIMITS.snippets} snippets are kept.`);
    const target = this.path(draft);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(`${target}.tmp`, serialize(draft));
    renameSync(`${target}.tmp`, target);
    const old =
      replaces === undefined
        ? undefined
        : snippets.find((known) => refOf(known).toLowerCase() === own);
    if (old !== undefined && this.path(old) !== target) this.remove(old);
    return exists ? "updated" : "created";
  }

  remove(snippet: Pick<Snippet, "folder" | "name">) {
    rmSync(this.path(snippet), { force: true });
    // An emptied folder goes too; rmdir refuses a folder that still holds anything.
    for (
      let folder = snippet.folder;
      folder !== "";
      folder = dirname(folder) === "." ? "" : dirname(folder)
    )
      try {
        rmdirSync(join(this.root, folder));
      } catch {
        break;
      }
  }
}
