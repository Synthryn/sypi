import type { Configuration } from "./config.ts";
import { sampleProblem, sizeProblem, type Draft } from "./draft.ts";
import { DocsError } from "./host.ts";
import { stagedChanges, type Change } from "./git.ts";
import { readSample } from "./sample.ts";
import { join } from "node:path";

type Category = "Added" | "Changed" | "Removed";
const CATEGORIES: readonly Category[] = ["Added", "Changed", "Removed"];
const FILES_PER_LINE_GROUP = 6;

const isTest = (path: string) =>
  /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.|_test\.|(^|\/)test_/u.test(path);
const isDoc = (path: string) => /\.(md|mdx|rst|txt)$/iu.test(path) || /(^|\/)docs?\//u.test(path);
const isLock = (path: string) =>
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock)$/u.test(
    path,
  );
const directory = (path: string) => path.split("/").slice(0, -1).slice(0, 2).join("/");

const category = (status: string): Category =>
  status === "A" || status === "C" ? "Added" : status === "D" ? "Removed" : "Changed";
const verb: Record<Category, string> = { Added: "Add", Changed: "Update", Removed: "Remove" };

/** The entry lines of staged `changes`, by Keep a Changelog category (empty categories left out). */
export function entryOf(changes: readonly Change[]): Map<Category, string[]> {
  const out = new Map<Category, string[]>();
  const push = (cat: Category, line: string) => out.set(cat, [...(out.get(cat) ?? []), line]);
  const real = changes.filter(
    (change) => !isTest(change.path) && !isDoc(change.path) && !isLock(change.path),
  );
  for (const cat of CATEGORIES) {
    const group = real.filter((change) => category(change.status) === cat);
    if (group.length === 0) continue;
    if (group.length <= FILES_PER_LINE_GROUP)
      for (const change of group)
        push(
          cat,
          change.from === undefined
            ? `${verb[cat]} \`${change.path}\`.`
            : `Rename \`${change.from}\` to \`${change.path}\`.`,
        );
    else {
      const folders = new Map<string, number>();
      for (const change of group)
        folders.set(
          directory(change.path) || ".",
          (folders.get(directory(change.path) || ".") ?? 0) + 1,
        );
      for (const [folder, count] of folders)
        push(cat, `${verb[cat]} ${count} file${count === 1 ? "" : "s"} in \`${folder}\`.`);
    }
  }
  const tests = changes.filter((change) => isTest(change.path)).length;
  const docs = changes.filter((change) => isDoc(change.path) && !isTest(change.path)).length;
  if (tests > 0) push("Changed", `Update ${tests} test file${tests === 1 ? "" : "s"}.`);
  if (docs > 0) push("Changed", `Update ${docs} documentation file${docs === 1 ? "" : "s"}.`);
  return out;
}

const UNRELEASED = /^##\s+\[?unreleased\]?/iu;

/** `existing` (a Keep a Changelog file, or nothing) with the entry's lines under its Unreleased section. */
export function mergeChangelog(
  existing: string | undefined,
  entry: ReadonlyMap<Category, readonly string[]>,
): string {
  const eol = existing?.includes("\r\n") ? "\r\n" : "\n";
  const lines = (existing ?? "").replace(/\r\n/gu, "\n").split("\n");
  if (existing === undefined || existing.trim() === "")
    lines.splice(0, lines.length, "# Changelog", "", "## [Unreleased]", "");
  let start = lines.findIndex((line) => UNRELEASED.test(line));
  if (start < 0) {
    const first = lines.findIndex((line) => /^##\s/u.test(line));
    const at = first < 0 ? lines.length : first;
    lines.splice(at, 0, "## [Unreleased]", "");
    start = at;
  }
  for (const cat of CATEGORIES) {
    const add = entry.get(cat);
    if (add === undefined) continue;
    let end = start + 1;
    while (end < lines.length && !/^##\s/u.test(lines[end] as string)) end++;
    const section = lines.slice(start + 1, end);
    const heading = section.findIndex(
      (line) => line.trim().toLowerCase() === `### ${cat.toLowerCase()}`,
    );
    if (heading < 0) {
      let at = end;
      while (at > start + 1 && lines[at - 1] === "") at--;
      const lead = lines[at - 1] === "" ? [] : [""];
      const tail = at < end || end >= lines.length ? [] : [""];
      lines.splice(at, 0, ...lead, `### ${cat}`, "", ...add.map((line) => `- ${line}`), ...tail);
      continue;
    }
    const from = start + 1 + heading;
    let to = from + 1;
    while (to < end && !/^###\s/u.test(lines[to] as string)) to++;
    const present = new Set(
      lines.slice(from, to).map((line) => line.replace(/^[-*]\s+/u, "").trim()),
    );
    let at = to;
    while (at > from + 1 && lines[at - 1] === "") at--;
    const fresh = add.filter((line) => !present.has(line));
    lines.splice(at, 0, ...fresh.map((line) => `- ${line}`));
  }
  while (lines.length > 1 && lines.at(-1) === "" && lines.at(-2) === "") lines.pop();
  if (lines.at(-1) !== "") lines.push("");
  return lines.join("\n").replace(/\n/gu, eol);
}

/** The CHANGELOG.md (or `target`) draft for what is staged in the workspace's repository. */
export async function draftChangelog(
  workspace: string,
  target: string,
  config: Configuration,
): Promise<{ draft: Draft; changes: readonly Change[] }> {
  const label = target === "" ? "CHANGELOG.md" : target;
  if (!/\.(md|markdown)$/iu.test(label)) throw new DocsError(`${label} is not a Markdown file.`);
  const changes = await stagedChanges(workspace);
  if (changes === undefined)
    throw new DocsError("The workspace is not a git repository (or git is not installed).");
  if (changes.length === 0)
    throw new DocsError("Nothing is staged: stage the changes with git add, then draft the entry.");
  let sample;
  try {
    sample = readSample(workspace, label, config.sampleBytes);
  } catch (error) {
    if (!(error instanceof DocsError) || !error.message.startsWith("Nothing at")) throw error;
  }
  const entry = entryOf(changes);
  const after = mergeChangelog(sample?.text, entry);
  const lines = [...entry.values()].reduce((sum, list) => sum + list.length, 0);
  return {
    changes,
    draft: {
      label,
      path: sample?.path ?? join(workspace, label),
      digest: sample?.digest ?? null,
      before: sample?.text ?? "",
      after,
      note: `${label}: ${lines} entry line${lines === 1 ? "" : "s"} from ${changes.length} staged file${changes.length === 1 ? "" : "s"}.`,
      problem: sample === undefined ? sizeProblem(label, after) : sampleProblem(sample, after),
    },
  };
}
