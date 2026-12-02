import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, posix, sep } from "node:path";

/** A refused or unanswerable request; its message is what the model reads. */
export class VaultError extends Error {}

export interface Link {
  /** The target as written, without alias or heading. */
  readonly target: string;
  /** Path of the note it reaches, or undefined when no note matches. */
  readonly to: string | undefined;
  readonly line: number;
}
export interface Task {
  readonly line: number;
  readonly done: boolean;
  readonly text: string;
}
export interface Heading {
  readonly line: number;
  readonly level: number;
  readonly text: string;
}
export interface Note {
  /** Vault-relative, `/` separated, with `.md`. */
  readonly path: string;
  readonly text: string;
  readonly mtimeMs: number;
  readonly properties: Readonly<Record<string, string | string[]>>;
  readonly tags: readonly string[];
  readonly tasks: readonly Task[];
  readonly headings: readonly Heading[];
  readonly rawLinks: readonly { target: string; markdown: boolean; line: number }[];
  /** Lines of the body, after any front matter. */
  readonly bodyStart: number;
}

const stem = (path: string) => path.replace(/\.md$/iu, "");

/** Replaces fenced and inline code with spaces and front matter with blank lines, keeping every line number. */
function mask(lines: string[], bodyStart: number): string[] {
  let fence: string | undefined;
  return lines.map((line, at) => {
    if (at < bodyStart) return "";
    const marker = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence !== undefined) {
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length)
        fence = undefined;
      return "";
    }
    if (marker !== undefined) {
      fence = marker;
      return "";
    }
    return line.replace(/(`+)[^`]*?\1/gu, (code) => " ".repeat(code.length));
  });
}

const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/u, "$2");
const inlineList = (value: string) =>
  value
    .replace(/^\[|\]$/gu, "")
    .split(",")
    .map(unquote)
    .filter((item) => item !== "");

/** The `key: value` pairs of a front matter block; lists may be inline or `- item` lines. */
function front(lines: string[]): { properties: Record<string, string | string[]>; end: number } {
  if (lines[0]?.trim() !== "---") return { properties: {}, end: 0 };
  const close = lines.findIndex((line, at) => at > 0 && /^(---|\.\.\.)\s*$/u.test(line));
  if (close < 0) return { properties: {}, end: 0 };
  const properties: Record<string, string | string[]> = {};
  for (let at = 1; at < close; at++) {
    const pair = /^([^\s:#-][^:]*):\s*(.*)$/u.exec(lines[at] ?? "");
    if (!pair) continue;
    const key = (pair[1] ?? "").trim();
    const value = (pair[2] ?? "").trim();
    if (value === "") {
      const items: string[] = [];
      while (/^\s*-\s+/u.test(lines[at + 1] ?? "") && at + 1 < close)
        items.push(unquote((lines[++at] ?? "").replace(/^\s*-\s+/u, "")));
      properties[key] = items;
    } else properties[key] = value.startsWith("[") ? inlineList(value) : unquote(value);
  }
  return { properties, end: close + 1 };
}

const TAG = /(?<![\p{L}\p{N}_/#&\\])#([\p{L}\p{N}_\-/]+)/gu;
const WIKI = /!?\[\[([^\]\n]+?)\]\]/gu;
const MARKDOWN = /(?<!!)\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu;

export function parse(path: string, text: string, mtimeMs: number): Note {
  const lines = text.split(/\r?\n/u);
  const { properties, end } = front(lines);
  const body = mask(lines, end);
  const tags = new Set<string>();
  for (const key of ["tags", "tag"]) {
    const value = properties[key];
    const items = Array.isArray(value) ? value : value === undefined ? [] : value.split(/[,\s]+/u);
    for (const item of items) if (item.replace(/^#/u, "") !== "") tags.add(item.replace(/^#/u, ""));
  }
  const tasks: Task[] = [];
  const headings: Heading[] = [];
  const rawLinks: Note["rawLinks"][number][] = [];
  body.forEach((line, at) => {
    for (const hit of line.matchAll(TAG)) {
      const tag = (hit[1] ?? "").replace(/\/+$/u, "");
      if (/\D/u.test(tag) && tag !== "") tags.add(tag);
    }
    const task = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.*)$/u.exec(line);
    if (task) tasks.push({ line: at + 1, done: task[1] !== " ", text: (task[2] ?? "").trim() });
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/u.exec(line);
    if (heading)
      headings.push({ line: at + 1, level: (heading[1] ?? "").length, text: heading[2] ?? "" });
    for (const hit of line.matchAll(WIKI)) {
      const target = (hit[1] ?? "").split("|")[0]?.split(/[#^]/u)[0]?.trim() ?? "";
      rawLinks.push({ target, markdown: false, line: at + 1 });
    }
    for (const hit of line.matchAll(MARKDOWN)) {
      const href = hit[1] ?? "";
      if (/^[a-z][a-z0-9+.-]*:/iu.test(href) || href.startsWith("#")) continue;
      let target = href.split("#")[0] ?? "";
      try {
        target = decodeURIComponent(target);
      } catch {
        // Keep the text as written.
      }
      rawLinks.push({ target, markdown: true, line: at + 1 });
    }
  });
  return {
    path,
    text,
    mtimeMs,
    properties,
    tags: [...tags],
    tasks,
    headings,
    rawLinks,
    bodyStart: end,
  };
}

/** Every note of a vault, and which note each link reaches. */
export interface Index {
  readonly notes: readonly Note[];
  readonly links: ReadonlyMap<string, readonly Link[]>;
  readonly backlinks: ReadonlyMap<string, readonly { from: string; line: number }[]>;
  /** The vault held more notes than the limit allows. */
  readonly cut: boolean;
}

const hasOtherExtension = (target: string) =>
  /\.[a-z0-9]{1,5}$/iu.test(target) && !/\.md$/iu.test(target);

function build(notes: Note[], cut: boolean): Index {
  const byStem = new Map<string, Note>();
  const byName = new Map<string, Note[]>();
  for (const note of notes) {
    byStem.set(stem(note.path).toLowerCase(), note);
    const name = stem(posix.basename(note.path)).toLowerCase();
    byName.set(name, [...(byName.get(name) ?? []), note]);
  }
  const links = new Map<string, Link[]>();
  const backlinks = new Map<string, { from: string; line: number }[]>();
  for (const note of notes) {
    const found: Link[] = [];
    for (const raw of note.rawLinks) {
      if (raw.target === "") continue;
      if (!raw.markdown && hasOtherExtension(raw.target)) continue;
      if (raw.markdown && hasOtherExtension(raw.target)) continue;
      const key = stem(raw.target).toLowerCase();
      let to: Note | undefined;
      if (raw.markdown)
        to = byStem.get(
          posix.normalize(posix.join(posix.dirname(note.path), stem(raw.target))).toLowerCase(),
        );
      else if (key.includes("/"))
        to = byStem.get(key) ?? notes.find((n) => stem(n.path).toLowerCase().endsWith(`/${key}`));
      else to = byName.get(key)?.toSorted((a, b) => a.path.length - b.path.length)[0];
      found.push({ target: raw.target, to: to?.path, line: raw.line });
      if (to !== undefined && to.path !== note.path)
        backlinks.set(to.path, [
          ...(backlinks.get(to.path) ?? []),
          { from: note.path, line: raw.line },
        ]);
    }
    links.set(note.path, found);
  }
  return { notes, links, backlinks, cut };
}

/** A hidden folder (`.obsidian`, `.trash`) holds the app's own files, not notes. */
const hidden = (name: string) => name.startsWith(".");

export class Vault {
  readonly root: string;
  constructor(
    readonly name: string,
    root: string,
    private readonly limits: { maxNotes: number; maxNoteBytes: number },
  ) {
    this.root = realpathSync(root);
  }

  /** The note and folder paths under `folder` ("" for the root), without descending into hidden folders. */
  paths(folder: string): { notes: string[]; folders: string[] } {
    const directory = folder === "" ? this.root : this.inside(folder);
    const notes: string[] = [];
    const folders: string[] = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (hidden(entry.name)) continue;
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isFile() && /\.md$/iu.test(entry.name)) notes.push(path);
    }
    return { notes: notes.toSorted(), folders: folders.toSorted() };
  }

  index(): Index {
    const notes: Note[] = [];
    let cut = false;
    const stack = [""];
    while (stack.length > 0 && !cut) {
      const folder = stack.pop() as string;
      const here = this.paths(folder);
      stack.push(...here.folders.toReversed());
      for (const path of here.notes) {
        const file = join(this.root, path);
        const stats = lstatSync(file);
        if (stats.size > this.limits.maxNoteBytes) continue;
        if (notes.length >= this.limits.maxNotes) {
          cut = true;
          break;
        }
        notes.push(parse(path, readFileSync(file, "utf8"), stats.mtimeMs));
      }
    }
    return build(
      notes.toSorted((a, b) => a.path.localeCompare(b.path)),
      cut,
    );
  }

  /**
   * The absolute path a vault-relative path names, refused when it could leave the vault: `..`, a
   * hidden folder, or a symlink whose target is outside. The nearest existing parent is resolved, so a
   * note that does not exist yet is judged by where it would be created.
   */
  inside(relative: string): string {
    const parts = relative.split("/");
    if (
      relative === "" ||
      relative.includes("\0") ||
      relative.includes("\\") ||
      parts.some((part) => part === "" || part === "." || part === ".." || hidden(part))
    )
      throw new VaultError(
        `"${relative}" is not a path inside the ${this.name} vault (no .., hidden folders or absolute paths).`,
      );
    const absolute = join(this.root, ...parts);
    let anchor = absolute;
    while (!existsSync(anchor)) anchor = dirname(anchor);
    const real = realpathSync(anchor);
    if (real !== this.root && !real.startsWith(this.root + sep))
      throw new VaultError(`"${relative}" resolves outside the ${this.name} vault.`);
    return absolute;
  }

  /** The note file for a path given with or without `.md`, or undefined. */
  locate(relative: string): string | undefined {
    for (const candidate of [relative, `${relative}.md`]) {
      const absolute = this.inside(candidate);
      if (existsSync(absolute) && statSync(absolute).isFile()) return candidate;
    }
    return undefined;
  }

  read(relative: string): Note {
    const path = this.locate(relative);
    if (path === undefined) throw new VaultError(`No note ${relative} in the ${this.name} vault.`);
    const file = this.inside(path);
    const stats = statSync(file);
    if (stats.size > this.limits.maxNoteBytes)
      throw new VaultError(
        `${path} is ${stats.size} bytes, over the ${this.limits.maxNoteBytes} byte note limit.`,
      );
    return parse(path, readFileSync(file, "utf8"), stats.mtimeMs);
  }

  /** Up to `limit` note paths (without `.md`) anywhere in the vault, in folder order, without reading them. */
  noteNames(limit: number): string[] {
    const names: string[] = [];
    const stack = [""];
    while (stack.length > 0 && names.length < limit) {
      const here = this.paths(stack.pop() as string);
      stack.push(...here.folders.toReversed());
      for (const path of here.notes) {
        if (names.length >= limit) break;
        names.push(path.replace(/\.md$/iu, ""));
      }
    }
    return names;
  }

  /** Creates or replaces one `.md` note inside the vault. */
  write(relative: string, content: string): string {
    const path = /\.md$/iu.test(relative) ? relative : `${relative}.md`;
    const absolute = this.inside(path);
    const existed = existsSync(absolute);
    if (existed && !statSync(absolute).isFile()) throw new VaultError(`${path} is a folder.`);
    mkdirSync(dirname(absolute), { recursive: true });
    const temporary = join(dirname(absolute), `.${basename(absolute)}.${process.pid}.tmp`);
    writeFileSync(temporary, content);
    renameSync(temporary, absolute);
    return `${existed ? "Replaced" : "Created"} ${this.name}/${path} (${Buffer.byteLength(content)} bytes)`;
  }
}

/** The vaults the settings name, each called after its folder (`-2`, `-3` when names repeat); folders that are not there are listed apart. */
export function openVaults(config: {
  vaults: readonly string[];
  maxNotes: number;
  maxNoteBytes: number;
}): { vaults: Vault[]; missing: string[] } {
  const names = new Map<string, number>();
  const vaults: Vault[] = [];
  const missing: string[] = [];
  for (const folder of config.vaults) {
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      missing.push(folder);
      continue;
    }
    const base = basename(folder.replace(/\/+$/u, "")) || "vault";
    const seen = (names.get(base) ?? 0) + 1;
    names.set(base, seen);
    vaults.push(new Vault(seen === 1 ? base : `${base}-${seen}`, folder, config));
  }
  return { vaults, missing };
}
