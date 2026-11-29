import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Configuration } from "./config.ts";
import { sampleProblem, sizeProblem, type Draft } from "./draft.ts";
import { DocsError } from "./host.ts";
import { readSample } from "./sample.ts";
import { ignored } from "./walk.ts";

/** What the repository says about itself; every field is empty when it says nothing. */
export interface Facts {
  readonly name: string;
  readonly description: string;
  /** Commands that set the project up, in order. */
  readonly install: readonly string[];
  /** Commands that run it. */
  readonly usage: readonly string[];
  /** Name and command of each script or task. */
  readonly scripts: readonly (readonly [string, string])[];
}

const read = (workspace: string, path: string): string | undefined => {
  try {
    const full = join(workspace, path);
    return statSync(full).isFile() && statSync(full).size < 1_048_576
      ? readFileSync(full, "utf8")
      : undefined;
  } catch {
    return undefined;
  }
};

/** The plain targets of a Makefile, each as the command `make <target>`. */
function makeTargets(text: string): [string, string][] {
  const out: [string, string][] = [];
  for (const line of text.split("\n")) {
    const m = /^([A-Za-z][\w-]*):(?!=)/u.exec(line);
    if (m && !out.some(([name]) => name === m[1])) out.push([`make ${m[1]}`, `make ${m[1]}`]);
  }
  return out.slice(0, 20);
}

function nodeFacts(workspace: string, json: string): Facts | undefined {
  let pkg: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    pkg = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const manager = existsSync(join(workspace, "pnpm-lock.yaml"))
    ? "pnpm"
    : existsSync(join(workspace, "yarn.lock"))
      ? "yarn"
      : existsSync(join(workspace, "bun.lock")) || existsSync(join(workspace, "bun.lockb"))
        ? "bun"
        : "npm";
  const run = (script: string) =>
    script === "test" && manager === "npm"
      ? "npm test"
      : script === "start" && manager === "npm"
        ? "npm start"
        : `${manager} ${manager === "npm" ? "run " : ""}${script}`;
  const scriptsObject = pkg["scripts"];
  const scripts: [string, string][] = [];
  if (scriptsObject && typeof scriptsObject === "object")
    for (const [name, command] of Object.entries(scriptsObject))
      if (typeof command === "string") scripts.push([name, command]);
  const name = typeof pkg["name"] === "string" ? pkg["name"] : "";
  const bin = pkg["bin"];
  const binNames =
    typeof bin === "string"
      ? [name.replace(/^@[^/]+\//u, "")]
      : bin && typeof bin === "object"
        ? Object.keys(bin)
        : [];
  const usage: string[] = [];
  const names = scripts.map(([script]) => script);
  for (const script of ["start", "dev"]) if (names.includes(script)) usage.push(run(script));
  if (usage.length === 0 && binNames[0] !== undefined) usage.push(`npx ${binNames[0]} --help`);
  const repository = pkg["repository"];
  const url =
    typeof repository === "string"
      ? repository
      : repository &&
          typeof repository === "object" &&
          typeof (repository as { url?: unknown }).url === "string"
        ? (repository as { url: string }).url
        : "";
  const clone = url.replace(/^git\+/u, "");
  return {
    name,
    description: typeof pkg["description"] === "string" ? pkg["description"] : "",
    install: [
      ...(/^https?:|^git@/u.test(clone) ? [`git clone ${clone}`] : []),
      `${manager} install`,
    ],
    usage,
    scripts: scripts.map(([script, command]) => [run(script), command]),
  };
}

function tomlString(text: string, key: string): string {
  return new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "mu").exec(text)?.[1] ?? "";
}

/** Reads package.json, pyproject.toml, Cargo.toml, go.mod and a Makefile; the first manifest found names the project. */
export function gatherFacts(workspace: string): Facts {
  const make = read(workspace, "Makefile");
  const tasks = make === undefined ? [] : makeTargets(make);
  const pkgText = read(workspace, "package.json");
  const node = pkgText === undefined ? undefined : nodeFacts(workspace, pkgText);
  if (node)
    return {
      ...node,
      scripts: [
        ...node.scripts,
        ...tasks.filter(([name]) => !node.scripts.some(([s]) => s === name)),
      ],
    };
  const pyproject = read(workspace, "pyproject.toml");
  if (pyproject !== undefined) {
    const name = tomlString(pyproject, "name");
    const entry = /^\[project\.scripts\]\n([\s\S]*?)(?:\n\[|$)/mu.exec(pyproject)?.[1] ?? "";
    const scripts = [...entry.matchAll(/^([\w.-]+)\s*=\s*"([^"]*)"/gmu)].map(
      (m): [string, string] => [m[1] as string, m[2] as string],
    );
    return {
      name,
      description: tomlString(pyproject, "description"),
      install: ["pip install -e ."],
      usage: scripts[0] ? [scripts[0][0]] : [],
      scripts: [...scripts, ...tasks],
    };
  }
  const requirements = read(workspace, "requirements.txt");
  if (requirements !== undefined)
    return {
      name: "",
      description: "",
      install: ["pip install -r requirements.txt"],
      usage: [],
      scripts: tasks,
    };
  const cargo = read(workspace, "Cargo.toml");
  if (cargo !== undefined)
    return {
      name: tomlString(cargo, "name"),
      description: tomlString(cargo, "description"),
      install: ["cargo build --release"],
      usage: ["cargo run"],
      scripts: [["cargo test", "cargo test"], ...tasks],
    };
  const gomod = read(workspace, "go.mod");
  if (gomod !== undefined)
    return {
      name: /^module\s+(\S+)/mu.exec(gomod)?.[1] ?? "",
      description: "",
      install: ["go build ./..."],
      usage: ["go run ."],
      scripts: [["go test ./...", "go test ./..."], ...tasks],
    };
  return { name: "", description: "", install: [], usage: [], scripts: tasks };
}

/** An indented tree of the top two levels of the workspace, at most `rows` lines; `omit` is a top-level name left out. */
export function structureOf(
  workspace: string,
  config: Configuration,
  omit = "",
  rows = 40,
): string {
  const lines: string[] = [];
  const list = (rel: string) => {
    try {
      return readdirSync(join(workspace, rel), { withFileTypes: true })
        .filter((entry) => !ignored(entry.name, config) && !(rel === "" && entry.name === omit))
        .toSorted(
          (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || (a.name < b.name ? -1 : 1),
        );
    } catch {
      return [];
    }
  };
  for (const entry of list("")) {
    if (lines.length >= rows) break;
    lines.push(entry.isDirectory() ? `${entry.name}/` : entry.name);
    if (!entry.isDirectory()) continue;
    const inner = list(entry.name);
    for (const child of inner.slice(0, 6))
      if (lines.length < rows) lines.push(`  ${child.name}${child.isDirectory() ? "/" : ""}`);
    if (inner.length > 6 && lines.length < rows) lines.push(`  … ${inner.length - 6} more`);
  }
  return lines.join("\n");
}

export const SECTIONS = ["install", "usage", "scripts", "structure"] as const;
type Section = (typeof SECTIONS)[number];
const HEADINGS: Record<Section, { title: string; match: RegExp }> = {
  install: { title: "Install", match: /^(install|installation|getting started|setup)$/iu },
  usage: { title: "Usage", match: /^usage$/iu },
  scripts: { title: "Scripts", match: /^(scripts|commands|development|tasks)$/iu },
  structure: {
    title: "Structure",
    match: /^(structure|project structure|layout|repository layout)$/iu,
  },
};
const marker = (section: Section) => `<!-- docs-gen:${section} -->`;
const fence = (lines: readonly string[]) => ["```sh", ...lines, "```"].join("\n");

function bodies(facts: Facts, tree: string): Partial<Record<Section, string>> {
  const out: Partial<Record<Section, string>> = {};
  if (facts.install.length > 0) out.install = fence(facts.install);
  if (facts.usage.length > 0) out.usage = fence(facts.usage);
  if (facts.scripts.length > 0)
    out.scripts = facts.scripts
      .slice(0, 30)
      .map(([name, command]) => `- \`${name}\`${command === name ? "" : ` — \`${command}\``}`)
      .join("\n");
  if (tree !== "") out.structure = `\`\`\`text\n${tree}\n\`\`\``;
  return out;
}

/** The README text after refreshing the sections it generated and appending the ones it lacks. */
export function mergeReadme(
  existing: string | undefined,
  facts: Facts,
  tree: string,
): { text: string; notes: string[] } {
  const wanted = bodies(facts, tree);
  const notes: string[] = [];
  const eol = existing?.includes("\r\n") ? "\r\n" : "\n";
  const lines = (existing ?? "").replace(/\r\n/gu, "\n").split("\n");
  const title = facts.name.replace(/^@[^/]+\//u, "");
  if (existing === undefined || existing.trim() === "") {
    lines.length = 0;
    if (title !== "") lines.push(`# ${title}`, "");
    if (facts.description !== "") lines.push(facts.description, "");
  }
  for (const section of SECTIONS) {
    const body = wanted[section];
    const { title: heading, match } = HEADINGS[section];
    if (body === undefined) {
      notes.push(`${heading}: nothing in the repository to build it from.`);
      continue;
    }
    const at = lines.findIndex(
      (line) => /^##\s+/u.test(line) && match.test(line.replace(/^##\s+/u, "").trim()),
    );
    const block = [`## ${heading}`, "", marker(section), "", ...body.split("\n"), ""];
    if (at < 0) {
      while (lines.length > 0 && lines.at(-1) === "") lines.pop();
      if (lines.length > 0) lines.push("");
      lines.push(...block);
      notes.push(`${heading}: added.`);
      continue;
    }
    let end = at + 1;
    while (end < lines.length && !/^#{1,2}\s/u.test(lines[end] as string)) end++;
    const own = lines.slice(at + 1, end).find((line) => line.trim() !== "");
    if (own?.trim() === marker(section)) {
      lines.splice(at, end - at, ...block);
      notes.push(`${heading}: refreshed.`);
    } else
      notes.push(`${heading}: kept, it is hand-written (no ${marker(section)} under the heading).`);
  }
  while (lines.length > 1 && lines.at(-1) === "" && lines.at(-2) === "") lines.pop();
  if (lines.at(-1) !== "") lines.push("");
  return { text: lines.join("\n").replace(/\n/gu, eol), notes };
}

/** The README of the workspace (or `target`) drafted from what the repository says about itself. */
export function draftReadme(
  workspace: string,
  target: string,
  config: Configuration,
): { draft: Draft; notes: string[] } {
  const label = target === "" ? "README.md" : target;
  if (!/\.(md|markdown)$/iu.test(label)) throw new DocsError(`${label} is not a Markdown file.`);
  let sample;
  try {
    sample = readSample(workspace, label, config.sampleBytes);
  } catch (error) {
    if (!(error instanceof DocsError) || !error.message.startsWith("Nothing at")) throw error;
  }
  const facts = gatherFacts(workspace);
  const { text, notes } = mergeReadme(sample?.text, facts, structureOf(workspace, config, label));
  const before = sample?.text ?? "";
  const added = notes.filter((note) => /: (added|refreshed)\./u.test(note)).length;
  return {
    draft: {
      label,
      path: sample?.path ?? join(workspace, label),
      digest: sample?.digest ?? null,
      before,
      after: text,
      note: `${label}: ${sample === undefined ? "new file" : "updated"}, ${added} section${added === 1 ? "" : "s"} written.`,
      problem: sample === undefined ? sizeProblem(label, text) : sampleProblem(sample, text),
    },
    notes,
  };
}
