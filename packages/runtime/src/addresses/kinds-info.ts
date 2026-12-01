import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { META_KINDS } from "../../../protocol/src/meta-address.ts";
import {
  AddressError,
  clipText,
  intQuery,
  lineRange,
  listing,
  type AddressEntry,
  type AddressRun,
  type SettingEntry,
} from "./types.ts";
import type { AddressKindSpec } from "./spec.ts";

const MAX_TEXT_BYTES = 64 * 1024;
const git = promisify(execFile);

export interface PluginInfo {
  readonly id: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly state: string;
  readonly name: string;
  readonly commands: readonly string[];
  readonly tools: readonly { readonly id: string; readonly description: string }[];
  readonly hooks: readonly string[];
  readonly surfaces: readonly string[];
  readonly capabilities: readonly string[];
}

const pluginEntry = (plugin: PluginInfo): AddressEntry => ({
  path: plugin.id,
  detail: `${plugin.version}  ${plugin.enabled ? plugin.state : "disabled"}  ${plugin.name}`,
});

const section = (title: string, rows: readonly string[]): string[] =>
  rows.length === 0 ? [] : [`${title}:`, ...rows.map((row) => `  ${row}`)];

export function pluginsKind(installed: () => readonly PluginInfo[]): AddressKindSpec {
  return {
    kind: "plugins",
    summary: META_KINDS.plugins,
    backing: "generated",
    selector: "lines",
    async list() {
      return installed().map(pluginEntry);
    },
    async read(run, address) {
      const [id] = address.path;
      if (id === undefined) return listing("plugins", await this.list(run));
      const plugin = installed().find((candidate) => candidate.id === id);
      if (plugin === undefined) throw new AddressError(`@plugins/${id}: not installed`);
      return lineRange(
        [
          `${plugin.name} (${plugin.id} ${plugin.version})`,
          `state: ${plugin.enabled ? plugin.state : "disabled"}`,
          ...section("commands", plugin.commands),
          ...section(
            "tools",
            plugin.tools.map((tool) => `${tool.id}  ${tool.description}`),
          ),
          ...section("hooks", plugin.hooks),
          ...section("client surfaces", plugin.surfaces),
          ...section("capabilities", plugin.capabilities),
        ].join("\n"),
        address.range,
      );
    },
  };
}

const settingRow = (setting: SettingEntry): AddressEntry => ({
  path: setting.key,
  detail: `${setting.value}  (${setting.source})`,
});

/** Settings are read-only here: no kind below offers a write, whatever the model-writes setting says. */
export function settingsKind(): AddressKindSpec {
  return {
    kind: "settings",
    summary: META_KINDS.settings,
    backing: "generated",
    selector: "lines",
    async list(run) {
      return run.settings.map(settingRow);
    },
    async read(run, address) {
      const key = address.path.join(".");
      const found = run.settings.filter(
        (setting) => key === "" || setting.key === key || setting.key.startsWith(`${key}.`),
      );
      if (found.length === 0) throw new AddressError(`@settings/${key}: no such setting`);
      const exact = found.find((setting) => setting.key === key);
      return exact === undefined
        ? listing("settings", found.map(settingRow))
        : `${exact.key} = ${exact.value}\nsource: ${exact.source}`;
    },
  };
}

const PAGE = /^[a-z0-9][a-z0-9-]*$/u;

export function docsKind(directory: string | undefined): AddressKindSpec {
  const pages = async (): Promise<string[]> =>
    directory === undefined
      ? []
      : (await readdir(directory).catch(() => []))
          .filter((name) => name.endsWith(".md"))
          .map((name) => name.slice(0, -3))
          .toSorted();
  return {
    kind: "docs",
    summary: META_KINDS.docs,
    backing: "generated",
    selector: "lines",
    async list() {
      return (await pages()).map((page) => ({ path: page, detail: "documentation page" }));
    },
    async read(run, address) {
      const [page] = address.path;
      if (page === undefined) return listing("docs", await this.list(run));
      if (!PAGE.test(page) || directory === undefined || !(await pages()).includes(page))
        throw new AddressError(`@docs/${page}: no such page; @docs lists them`);
      const text = await readFile(join(directory, `${page}.md`), "utf8");
      return clipText(lineRange(text, address.range), MAX_TEXT_BYTES);
    },
  };
}

export function skillsKind(): AddressKindSpec {
  return {
    kind: "skills",
    summary: META_KINDS.skills,
    backing: "generated",
    selector: "lines",
    available: (run) => run.skills.length > 0,
    async list(run) {
      return run.skills.map((skill) => ({ path: skill.id, detail: "selected for this run" }));
    },
    async read(run, address) {
      const [id] = address.path;
      if (id === undefined) return listing("skills", await this.list(run));
      const skill = run.skills.find((candidate) => candidate.id === id);
      if (skill === undefined) throw new AddressError(`@skills/${id}: not selected for this run`);
      return clipText(lineRange(skill.text, address.range), MAX_TEXT_BYTES);
    },
  };
}

export function rulesKind(): AddressKindSpec {
  return {
    kind: "rules",
    summary: META_KINDS.rules,
    backing: "generated",
    selector: "lines",
    async list() {
      return [
        { path: "all", detail: "the composed rule text" },
        { path: "sources", detail: "the rule files that applied or were skipped" },
      ];
    },
    async read(run, address) {
      const [name] = address.path;
      const rules = await run.rules();
      if (name === undefined || name === "sources")
        return rules === undefined || rules.sources.length === 0
          ? "@rules: no rule file applies to this run"
          : rules.sources.map((source) => `${source.kind}  ${source.id}`).join("\n");
      if (name !== "all")
        throw new AddressError(`@rules/${name}: use @rules/all or @rules/sources`);
      return lineRange(rules?.text ?? "", address.range);
    },
  };
}

const REV = /^[A-Za-z0-9][A-Za-z0-9._/~^@-]{0,200}$/u;

/** Inherited GIT_* variables would redirect the command; the repository's own config must not run programs. */
function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
  };
}

async function runGit(root: string, args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await git(
      "git",
      [
        "--no-pager",
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.quotepath=off",
        ...args,
      ],
      { cwd: root, timeout: 10_000, maxBuffer: 1024 * 1024, env: gitEnvironment() },
    );
    return stdout;
  } catch {
    throw new AddressError("git could not answer; is the workspace a repository?");
  }
}

/** Flags that keep a repository's diff drivers and signature programs from running. */
const NO_PROGRAMS = ["--no-ext-diff", "--no-textconv", "--no-show-signature"];

export function gitKind(): AddressKindSpec {
  return {
    kind: "git",
    summary: META_KINDS.git,
    backing: "generated",
    selector: "opaque",
    available: (run) => run.workspaceReadable,
    async list() {
      return [
        { path: "log", detail: "recent commits (?n=20)" },
        { path: "branches", detail: "local and remote branches" },
        { path: "diff", detail: "working tree changes (?staged=1, or diff/<rev>)" },
        { path: "HEAD", detail: "the latest commit; any branch, tag or commit id works" },
      ];
    },
    async read(run, address) {
      if (!run.workspaceReadable)
        throw new AddressError("@git needs a read grant that covers the whole workspace");
      const [first, ...rest] = address.path;
      if (first === undefined) return listing("git", await this.list(run));
      const root = run.workspaceRoot;
      let out: string;
      if (first === "log") {
        const n = intQuery(address, "n", 20, 1, 200);
        out = await runGit(root, ["log", "--oneline", "--decorate", `-n${n}`, ...NO_PROGRAMS]);
      } else if (first === "branches") {
        out = await runGit(root, ["branch", "-a", "--format=%(HEAD) %(refname:short)  %(subject)"]);
      } else if (first === "diff") {
        const rev = rest[0];
        if (rev !== undefined && !REV.test(rev)) throw new AddressError("not a revision name");
        out = await runGit(root, [
          "diff",
          ...NO_PROGRAMS.slice(0, 2),
          ...(address.query["staged"] === undefined ? [] : ["--staged"]),
          ...(rev === undefined ? [] : [rev]),
          "--",
        ]);
      } else {
        if (!REV.test(first)) throw new AddressError("not a revision name");
        out = await runGit(root, [
          "show",
          "--stat",
          "--patch",
          "--no-color",
          ...NO_PROGRAMS,
          first,
          "--",
        ]);
      }
      return clipText(lineRange(out === "" ? "(empty)" : out, address.range), MAX_TEXT_BYTES);
    },
  };
}

const GRAMMAR = [
  "Meta addresses: @kind/path?query:from-to. The agent's own handles on things SyPi keeps.",
  "read: the text (:from-to picks lines); a bare @kind lists it. @kind/<entry> reads one entry.",
  "search: one address, or a container (@out) or glob (@out/*.md) to search its entries.",
  "write, edit: only kinds marked writable below, only when the user allows model writes.",
  "command: an @file-backed argument becomes its real path; `> @out/name` saves output as an artifact.",
  'Names with spaces are quoted: @"out/my notes.md":3-9. A file named like a kind is @./name.',
  "Selectors: :a-b is lines (1-based, inclusive); ?key=value is the kind's own (see @session, @git).",
];

/** The kinds this run can use, one line each, with the grammar; `kinds` is the router's view of the run. */
export function helpKind(
  kinds: (run: AddressRun) => readonly {
    readonly kind: string;
    readonly summary: string;
    readonly writable: boolean;
  }[],
): AddressKindSpec {
  return {
    kind: "help",
    summary: META_KINDS.help,
    backing: "generated",
    selector: "lines",
    async list() {
      return [];
    },
    async read(run, address) {
      const rows = kinds(run).map(
        ({ kind, summary, writable }) => `@${kind}  ${summary}${writable ? " (writable)" : ""}`,
      );
      return lineRange([...GRAMMAR, "", ...rows].join("\n"), address.range);
    },
  };
}
