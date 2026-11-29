import { join, posix } from "node:path";
import type { Configuration } from "./config.ts";
import { sampleProblem, sizeProblem, type Draft } from "./draft.ts";
import { DocsError } from "./host.ts";
import { locate, readSample } from "./sample.ts";
import { languageOf } from "./scan.ts";
import { walk } from "./walk.ts";

export interface Module {
  /** Path relative to the explained folder. */
  readonly path: string;
  readonly language: string;
  readonly lines: number;
  /** The file's own words about itself: its header comment or module docstring. */
  readonly summary: string;
  /** The folder's files it imports. */
  readonly imports: readonly string[];
  /** The files that import it. */
  readonly usedBy: readonly string[];
}

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
const ENTRY_NAMES =
  /^(index|main|mod|lib|app|server|cli|__init__|__main__|cmd)\.[a-z]+$|^main\.go$/u;

/** The first sentence of a file's header comment, empty when it has none. */
export function summaryOfFile(language: string, text: string): string {
  const lines = text.split("\n").map((line) => line.replace(/\r$/u, ""));
  let body: string[] = [];
  if (language === "python") {
    const at = lines.findIndex((line) => line.trim() !== "" && !line.startsWith("#"));
    const m = /^\s*[rRuU]?("""|''')([\s\S]*)$/u.exec(lines.slice(at).join("\n"));
    if (at >= 0 && m) body = (m[2] as string).split(m[1] as string)[0]?.split("\n") ?? [];
  } else if (language === "rust" && lines.some((line) => line.startsWith("//!")))
    body = lines.filter((line) => line.startsWith("//!")).map((line) => line.slice(3));
  else {
    let at = 0;
    const preamble = language === "go" ? /^\s*$/u : /^(\s*$|#!|["']use strict)/u;
    while (at < lines.length && preamble.test(lines[at] as string)) at++;
    if (language === "go") {
      const pkg = lines.findIndex((line) => line.startsWith("package "));
      let k = pkg - 1;
      const found: string[] = [];
      while (k >= 0 && (lines[k] as string).startsWith("//"))
        found.unshift((lines[k--] as string).slice(2));
      body = found;
    } else if ((lines[at] ?? "").trim().startsWith("/*")) {
      const block: string[] = [];
      for (let k = at; k < lines.length; k++) {
        block.push((lines[k] as string).replace(/^\s*\/?\*+\/?\s?/u, "").replace(/\*\/\s*$/u, ""));
        if ((lines[k] as string).includes("*/")) break;
      }
      body = block;
    } else
      while (at < lines.length && (lines[at] as string).trim().startsWith("//"))
        body.push((lines[at++] as string).replace(/^\s*\/\/\/?\s?/u, ""));
  }
  const text1 = body
    .map((line) => line.trim())
    .filter(
      (line) =>
        line !== "" &&
        !/^(eslint|prettier|@ts-|istanbul|biome|go:|nolint|-\*-|!)/u.test(line) &&
        !/^@\w/u.test(line),
    )
    .join(" ");
  const sentence = /^(.*?[.!?])(\s|$)/u.exec(text1)?.[1] ?? text1;
  return clip(sentence, 120);
}

/** The folder's files a source file imports, as paths relative to the folder (only those that exist). */
export function importsOf(
  language: string,
  path: string,
  text: string,
  files: ReadonlySet<string>,
): string[] {
  const out = new Set<string>();
  const dir = posix.dirname(path);
  const hit = (candidates: readonly string[]) => {
    const found = candidates.find((candidate) => files.has(candidate) && candidate !== path);
    if (found !== undefined) out.add(found);
  };
  if (language === "typescript" || language === "javascript") {
    for (const m of text.matchAll(
      /(?:from|import|require\(|import\()\s*["'](\.{1,2}(?:\/[^"']*)?)["']/gu,
    )) {
      const base = posix.normalize(posix.join(dir, m[1] as string));
      const bare = base.replace(/\.[cm]?[jt]sx?$/u, "");
      hit([
        base,
        ...[".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].flatMap((ext) => [
          `${bare}${ext}`,
          `${base}${ext}`,
          `${base}/index${ext}`,
        ]),
      ]);
    }
  } else if (language === "python") {
    for (const m of text.matchAll(/^\s*from\s+(\.+)([\w.]*)\s+import\s+([\w, ]+)/gmu)) {
      let base = dir;
      for (let up = 1; up < (m[1] as string).length; up++) base = posix.dirname(base);
      const module = (m[2] as string).replace(/\./gu, "/");
      if (module !== "")
        hit([posix.join(base, `${module}.py`), posix.join(base, module, "__init__.py")]);
      else
        for (const name of (m[3] as string).split(","))
          hit([
            posix.join(base, `${name.trim()}.py`),
            posix.join(base, name.trim(), "__init__.py"),
          ]);
    }
    for (const m of text.matchAll(/^\s*(?:from|import)\s+([A-Za-z_][\w]*(?:\.[\w]+)*)/gmu)) {
      const module = (m[1] as string).replace(/\./gu, "/");
      hit([`${module}.py`, `${module}/__init__.py`, posix.join(dir, `${module}.py`)]);
    }
  } else if (language === "rust") {
    for (const m of text.matchAll(/^\s*(?:pub\s+)?mod\s+(\w+)\s*;/gmu))
      hit([posix.join(dir, `${m[1]}.rs`), posix.join(dir, m[1] as string, "mod.rs")]);
    for (const m of text.matchAll(/\buse\s+crate::(\w+)/gu))
      hit([`${m[1]}.rs`, `${m[1]}/mod.rs`, `src/${m[1]}.rs`]);
  }
  return [...out];
}

/** The source files of a folder as modules with what they import and who imports them. */
export function modulesOf(
  workspace: string,
  folder: string,
  config: Configuration,
): { modules: Module[]; skipped: number; truncated: boolean; lines: number } {
  const { info } = locate(workspace, folder === "" ? "." : folder);
  if (!info.isDirectory()) throw new DocsError(`${folder} is not a folder.`);
  const root = folder === "" || folder === "." ? "" : folder.replace(/\/+$/u, "");
  const listed = walk(workspace, root === "" ? "." : root, config, config.explainFiles);
  const relative = (path: string) => (root === "" ? path : path.slice(root.length + 1));
  const sources = listed.files.flatMap((path) => {
    const language = languageOf(path);
    return language === undefined ? [] : [{ path, language }];
  });
  const names = new Set(sources.map((source) => relative(source.path)));
  const raw = new Map<
    string,
    { language: string; lines: number; summary: string; imports: string[] }
  >();
  let skipped = 0;
  for (const { path, language } of sources) {
    let text: string;
    try {
      text = readSample(workspace, path, config.sampleBytes).text;
    } catch (error) {
      if (error instanceof DocsError) {
        skipped++;
        continue;
      }
      throw error;
    }
    const rel = relative(path);
    raw.set(rel, {
      language,
      lines: text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0),
      summary: summaryOfFile(language, text),
      imports: importsOf(language, rel, text, names),
    });
  }
  const usedBy = new Map<string, string[]>();
  for (const [path, file] of raw)
    for (const target of file.imports) usedBy.set(target, [...(usedBy.get(target) ?? []), path]);
  const modules = [...raw].map(
    ([path, file]): Module => ({ path, ...file, usedBy: usedBy.get(path) ?? [] }),
  );
  return {
    modules,
    skipped,
    truncated: listed.truncated,
    lines: modules.reduce((sum, module) => sum + module.lines, 0),
  };
}

const NAMES: Record<string, string> = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  python: "Python",
  go: "Go",
  rust: "Rust",
};
const cell = (value: string) => value.replace(/\|/gu, "\\|");
const list = (paths: readonly string[], max: number) =>
  paths.length === 0
    ? ""
    : paths
        .slice(0, max)
        .map((path) => `\`${path}\``)
        .join(", ") + (paths.length > max ? `, … ${paths.length - max} more` : "");

/** The Markdown overview of a folder's structure. */
export function overview(folder: string, modules: readonly Module[], truncated: boolean): string {
  const title = folder === "" || folder === "." ? "the workspace" : `\`${folder}\``;
  const out = [
    `# Architecture of ${folder === "" || folder === "." ? "the workspace" : folder}`,
    "",
    "<!-- docs-gen:explain -->",
    "",
  ];
  if (modules.length === 0)
    return [...out, `No source files were found in ${title}.`, ""].join("\n");
  const byLanguage = new Map<string, { files: number; lines: number }>();
  for (const module of modules) {
    const entry = byLanguage.get(module.language) ?? { files: 0, lines: 0 };
    byLanguage.set(module.language, { files: entry.files + 1, lines: entry.lines + module.lines });
  }
  const total = modules.reduce((sum, module) => sum + module.lines, 0);
  out.push(
    "## Overview",
    "",
    `${title} holds ${modules.length} source file${modules.length === 1 ? "" : "s"} and ${total} lines: ` +
      [...byLanguage]
        .toSorted((a, b) => b[1].lines - a[1].lines)
        .map(
          ([language, { files, lines }]) =>
            `${NAMES[language] ?? language} ${files} file${files === 1 ? "" : "s"} (${lines} lines)`,
        )
        .join(", ") +
      ".",
    "",
  );
  if (truncated)
    out.push(
      "_The folder is larger than the scan limit (setting explainFiles); the overview is partial._",
      "",
    );
  const entries = modules.filter(
    (module) =>
      ENTRY_NAMES.test(posix.basename(module.path)) ||
      (module.usedBy.length === 0 && module.imports.length > 0),
  );
  if (entries.length > 0)
    out.push(
      "## Entry points",
      "",
      ...entries
        .slice(0, 12)
        .map(
          (module) => `- \`${module.path}\`${module.summary === "" ? "" : ` — ${module.summary}`}`,
        ),
      "",
    );
  const shared = modules
    .filter((module) => module.usedBy.length >= 2)
    .toSorted((a, b) => b.usedBy.length - a.usedBy.length);
  if (shared.length > 0)
    out.push(
      "## Shared modules",
      "",
      ...shared
        .slice(0, 10)
        .map(
          (module) =>
            `- \`${module.path}\` — used by ${module.usedBy.length} files${module.summary === "" ? "" : `: ${module.summary}`}`,
        ),
      "",
    );
  const folders = new Map<string, Module[]>();
  for (const module of modules) {
    const dir = posix.dirname(module.path);
    folders.set(dir === "." ? "" : (dir.split("/")[0] as string), [
      ...(folders.get(dir === "." ? "" : (dir.split("/")[0] as string)) ?? []),
      module,
    ]);
  }
  const named = [...folders].filter(([dir]) => dir !== "");
  if (named.length > 0)
    out.push(
      "## Folders",
      "",
      ...named.map(
        ([dir, inside]) =>
          `- \`${dir}/\` — ${inside.length} file${inside.length === 1 ? "" : "s"}, ${inside.reduce((sum, module) => sum + module.lines, 0)} lines`,
      ),
      "",
    );
  out.push(
    "## Modules",
    "",
    "| File | Lines | Role | Imports | Used by |",
    "| --- | ---: | --- | --- | --- |",
  );
  for (const module of modules.slice(0, 60))
    out.push(
      `| \`${module.path}\` | ${module.lines} | ${cell(module.summary)} | ${cell(list(module.imports, 4))} | ${cell(list(module.usedBy, 4))} |`,
    );
  if (modules.length > 60) out.push("", `… ${modules.length - 60} more files not listed.`);
  out.push("");
  return out.join("\n");
}

/** `ARCHITECTURE.md` of a folder, drafted from its files. */
export function draftExplain(
  workspace: string,
  folder: string,
  config: Configuration,
): { draft: Draft; modules: readonly Module[]; notes: string[] } {
  const { modules, skipped, truncated } = modulesOf(workspace, folder, config);
  const text = overview(folder, modules, truncated);
  const label =
    folder === "" || folder === "."
      ? "ARCHITECTURE.md"
      : `${folder.replace(/\/+$/u, "")}/ARCHITECTURE.md`;
  let existing;
  try {
    existing = readSample(workspace, label, config.sampleBytes);
  } catch (error) {
    if (!(error instanceof DocsError) || !error.message.startsWith("Nothing at")) throw error;
  }
  const notes: string[] = [];
  if (skipped > 0)
    notes.push(`${skipped} file${skipped === 1 ? "" : "s"} could not be read and are left out.`);
  if (existing !== undefined && !existing.text.includes("<!-- docs-gen:explain -->"))
    notes.push(`${label} exists and was not generated here; applying the draft replaces it.`);
  return {
    modules,
    notes,
    draft: {
      label,
      path: existing?.path ?? join(workspace, label),
      digest: existing?.digest ?? null,
      before: existing?.text ?? "",
      after: text,
      note: `${label}: overview of ${modules.length} source file${modules.length === 1 ? "" : "s"}.`,
      problem: existing === undefined ? sizeProblem(label, text) : sampleProblem(existing, text),
    },
  };
}
