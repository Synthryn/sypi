import { readdirSync } from "node:fs";
import { posix } from "node:path";
import type { Configuration } from "./config.ts";
import type { Library } from "./library.ts";
import { linksOf, type Found } from "./markdown.ts";

export type Problem = "file" | "anchor" | "case" | "image" | "outside" | "empty" | "external";

export interface Target {
  readonly kind: "external" | "file" | "other" | "empty";
  /** Workspace-relative path of a local target (the document itself for a bare `#anchor`). */
  readonly path: string;
  readonly anchor: string;
  /** A local path that leaves the workspace. */
  readonly outside: boolean;
}

const decode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** What a link's destination points at, from the document `from` (workspace-relative). */
export function classify(target: string, from: string): Target {
  const text = target.trim();
  const none = { path: "", anchor: "", outside: false };
  if (text === "") return { kind: "empty", ...none };
  if (/^(https?:)?\/\//iu.test(text)) return { kind: "external", ...none };
  if (/^[a-z][a-z0-9+.-]*:/iu.test(text)) return { kind: "other", ...none };
  const hash = text.indexOf("#");
  const anchor = hash < 0 ? "" : decode(text.slice(hash + 1)).replace(/^user-content-/u, "");
  const rest = (hash < 0 ? text : text.slice(0, hash)).replace(/\?.*$/u, "");
  if (rest === "") return { kind: "file", path: from, anchor, outside: false };
  const joined = rest.startsWith("/")
    ? posix.normalize(decode(rest).slice(1))
    : posix.normalize(posix.join(posix.dirname(from), decode(rest)));
  const outside = joined === ".." || joined.startsWith("../");
  return { kind: "file", path: joined.replace(/\/$/u, "") || ".", anchor, outside };
}

export type Existence = "yes" | "no" | { readonly differs: string };

/** Whether a workspace-relative path exists with exactly this letter case; directories are listed once per run. */
export function existence(
  workspace: string,
  path: string,
  listed: Map<string, string[]>,
): Existence {
  if (path === ".") return "yes";
  let here = "";
  let differs = false;
  for (const part of path.split("/")) {
    let names = listed.get(here);
    if (!names) {
      try {
        names = readdirSync(posix.join(workspace, here));
      } catch {
        return "no";
      }
      listed.set(here, names);
    }
    let name = part;
    if (!names.includes(part)) {
      const near = names.find((other) => other.toLowerCase() === part.toLowerCase());
      if (near === undefined) return "no";
      [name, differs] = [near, true];
    }
    here = here === "" ? name : `${here}/${name}`;
  }
  return differs ? { differs: here } : "yes";
}

/** What is wrong with a local target (a file, a picture or an anchor in a document), or undefined. */
export function inspect(
  library: Library,
  config: Configuration,
  target: Target,
  image: boolean,
  listed: Map<string, string[]>,
): { problem: Problem; why: string } | undefined {
  if (target.outside) return { problem: "outside", why: "points outside the workspace" };
  const found = existence(library.workspace, target.path, listed);
  if (found === "no")
    return {
      problem: image ? "image" : "file",
      why: image ? "image not found" : `${target.path} not found`,
    };
  if (found !== "yes")
    return config.checkCase
      ? { problem: "case", why: `the file is ${found.differs} (the case differs)` }
      : undefined;
  if (!config.checkAnchors || target.anchor === "" || image || !library.isDoc(target.path, config))
    return undefined;
  const known = library.doc(target.path, config)?.anchors;
  const lines = /^L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?$/u.test(target.anchor);
  return known && !lines && !known.has(target.anchor) && !known.has(target.anchor.toLowerCase())
    ? { problem: "anchor", why: `no heading or id "${target.anchor}" in ${target.path}` }
    : undefined;
}

export interface Broken {
  readonly file: string;
  readonly line: number;
  readonly target: string;
  readonly problem: Problem;
  readonly why: string;
}
export interface Report {
  readonly files: number;
  readonly links: number;
  readonly broken: readonly Broken[];
  /** External links found, how many were fetched, how many could not be (no destination or no answer). */
  readonly external: number;
  readonly fetched: number;
  readonly unchecked: number;
  readonly notes: readonly string[];
}

/** How an external address answered: a status code, or why it could not be asked. */
export type Fetch = (url: string) => Promise<{ status: number } | { failed: string }>;

const NOT_A_VERDICT = new Set([401, 403, 405, 406, 429, 999]);
const wildcard = (pattern: string) =>
  new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/gu, "\\$&").replaceAll("*", ".*")}$`, "iu");

/** Checks every link of the given documents: local paths and anchors always, external addresses only when `fetch` is given. */
export async function checkLinks(
  library: Library,
  config: Configuration,
  docs: readonly string[],
  fetch: Fetch | undefined,
): Promise<Report> {
  const skip = config.ignoreLinks.map(wildcard);
  const listed = new Map<string, string[]>();
  const broken: Broken[] = [];
  const external = new Map<string, Found & { file: string }>();
  let links = 0;
  let files = 0;
  for (const file of docs) {
    const doc = library.doc(file, config);
    if (!doc) continue;
    files++;
    for (const link of doc.blocks.flatMap(linksOf)) {
      if (skip.some((pattern) => pattern.test(link.target))) continue;
      if (link.image && !config.checkImages) continue;
      const target = classify(link.target, file);
      if (target.kind === "other") continue;
      links++;
      const bad = (problem: Problem, why: string) =>
        broken.push({ file, line: link.line, target: link.target.trim(), problem, why });
      if (target.kind === "empty") bad("empty", "the link has no destination");
      else if (target.kind === "external") {
        const url = link.target.trim().replace(/^\/\//u, "https://");
        if (!external.has(url)) external.set(url, { ...link, file });
      } else {
        const found = inspect(library, config, target, link.image, listed);
        if (found) bad(found.problem, found.why);
      }
    }
  }
  let fetched = 0;
  let unchecked = 0;
  const notes: string[] = [];
  if (fetch)
    for (const [url, first] of [...external].slice(0, config.externalMax)) {
      const answer = await fetch(url);
      if ("failed" in answer) {
        unchecked++;
        if (notes.length < 3 && !notes.includes(answer.failed)) notes.push(answer.failed);
      } else {
        fetched++;
        if (answer.status >= 400 && !NOT_A_VERDICT.has(answer.status))
          broken.push({
            file: first.file,
            line: first.line,
            target: url,
            problem: "external",
            why: `HTTP ${answer.status}`,
          });
      }
    }
  if (fetch) unchecked += Math.max(0, external.size - config.externalMax);
  return {
    files,
    links,
    broken: broken.toSorted((a, b) =>
      a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line,
    ),
    external: external.size,
    fetched,
    unchecked: fetch ? unchecked : external.size,
    notes,
  };
}
