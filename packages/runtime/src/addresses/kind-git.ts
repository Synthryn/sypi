import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { META_KINDS } from "../../../protocol/src/meta-address.ts";
import type { AddressKindSpec } from "./spec.ts";
import {
  AddressError,
  clipText,
  intQuery,
  lineRange,
  listing,
  type AddressEntry,
} from "./types.ts";

const MAX_TEXT_BYTES = 64 * 1024;
const git = promisify(execFile);

const REV = /^[A-Za-z0-9][A-Za-z0-9._/~^@-]{0,200}$/u;
const SHA = /^[0-9a-fA-F]{4,64}$/u;
const MAX_COMPLETIONS = 30;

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

/** Names and subjects come from the repository; one tidy line each. */
const tidy = (text: string): string => text.replace(/\p{Cc}/gu, " ").slice(0, 80);

const rows = (out: string, detail: string, prefix = ""): AddressEntry[] =>
  out
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [name = "", subject] = line.split("\t");
      return { path: `${prefix}${tidy(name)}`, detail: tidy(subject ?? detail) };
    });

const branchNames = async (root: string) =>
  rows(
    await runGit(root, [
      "for-each-ref",
      "--count=200",
      "--format=%(refname:short)",
      "refs/heads",
      "refs/remotes",
    ]),
    "branch",
  );

const tagNames = async (root: string, prefix = "") =>
  rows(
    await runGit(root, [
      "for-each-ref",
      "--sort=-creatordate",
      "--count=100",
      "--format=%(refname:short)%09%(subject)",
      "refs/tags",
    ]),
    "tag",
    prefix,
  );

const recentCommits = async (root: string) =>
  rows(
    await runGit(root, ["log", `-n${MAX_COMPLETIONS}`, "--format=%h%x09%s", "--no-show-signature"]),
    "commit",
    "commit/",
  );

/** `@git/feature/x` arrives as segments; names with `/` are one revision. */
const segments = (path: readonly string[]): string[] => path.flatMap((part) => part.split("/"));

const show = (root: string, rev: string) =>
  runGit(root, ["show", "--stat", "--patch", "--no-color", ...NO_PROGRAMS, rev, "--"]);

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
        { path: "tag", detail: "tags; tag/<name> shows one" },
        { path: "commit", detail: "recent commits; commit/<sha> shows one" },
        { path: "diff", detail: "working tree changes; diff/staged, diff/unstaged, diff/<rev>" },
        { path: "HEAD", detail: "the latest commit; any branch, tag or commit id works" },
      ];
    },
    async complete(run, prefix) {
      if (!run.workspaceReadable) return [];
      const root = run.workspaceRoot;
      const head = prefix.includes("/") ? prefix.slice(0, prefix.indexOf("/")) : undefined;
      try {
        const candidates: readonly AddressEntry[] =
          head === "tag"
            ? await tagNames(root, "tag/")
            : head === "commit"
              ? await recentCommits(root)
              : head === "diff"
                ? [
                    { path: "diff/staged", detail: "changes staged for commit" },
                    { path: "diff/unstaged", detail: "changes not yet staged" },
                    ...(await branchNames(root)).map((entry) => ({
                      ...entry,
                      path: `diff/${entry.path}`,
                    })),
                  ]
                : [...(await this.list(run)), ...(await branchNames(root))];
        return candidates.filter((entry) => entry.path.startsWith(prefix)).slice(0, 100);
      } catch {
        return [];
      }
    },
    async read(run, address) {
      if (!run.workspaceReadable)
        throw new AddressError("@git needs a read grant that covers the whole workspace");
      const [first, ...rest] = segments(address.path);
      if (first === undefined) return listing("git", await this.list(run));
      const root = run.workspaceRoot;
      const name = rest.join("/");
      let out: string;
      if (first === "log") {
        const n = intQuery(address, "n", 20, 1, 200);
        out = await runGit(root, ["log", "--oneline", "--decorate", `-n${n}`, ...NO_PROGRAMS]);
      } else if (first === "branches") {
        out = await runGit(root, ["branch", "-a", "--format=%(HEAD) %(refname:short)  %(subject)"]);
      } else if (first === "tag") {
        if (name === "")
          out = (await tagNames(root)).map((e) => `${e.path}  ${e.detail}`).join("\n");
        else if (!REV.test(name)) throw new AddressError("not a tag name");
        else out = await show(root, `refs/tags/${name}`);
      } else if (first === "commit") {
        if (name === "")
          out = (await recentCommits(root))
            .map((e) => `${e.path.slice(7)}  ${e.detail}`)
            .join("\n");
        else if (!SHA.test(name)) throw new AddressError("a commit id is 4 to 64 hex digits");
        else out = await show(root, `${name}^{commit}`);
      } else if (first === "diff") {
        if (name !== "" && !["staged", "unstaged"].includes(name) && !REV.test(name))
          throw new AddressError("not a revision name");
        const staged = name === "staged" || (name === "" && address.query["staged"] !== undefined);
        const rev = name === "" || name === "staged" || name === "unstaged" ? [] : [name];
        out = await runGit(root, [
          "diff",
          ...NO_PROGRAMS.slice(0, 2),
          ...(staged ? ["--staged"] : []),
          ...rev,
          "--",
        ]);
      } else {
        const rev = [first, ...rest].join("/");
        if (!REV.test(rev)) throw new AddressError("not a revision name");
        out = await show(root, rev);
      }
      return clipText(lineRange(out === "" ? "(empty)" : out, address.range), MAX_TEXT_BYTES);
    },
  };
}
