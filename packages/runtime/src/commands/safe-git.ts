/**
 * Git inside a user's folder. The folder's `.git/config` can name programs (monitor, hooks,
 * filters, drivers, signers, ssh, ...): every git SyPi starts there goes through this, so that
 * opening a folder runs none of them.
 */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";

export interface SafeGit {
  /** The complete argument list for `git`. */
  readonly args: string[];
  readonly env: NodeJS.ProcessEnv;
  /** Filter drivers of the repository that were not run; files they cover show unfiltered. */
  readonly skipped: readonly string[];
}

export interface SafeGitOptions {
  /** The environment to extend; defaults to this process's. */
  readonly env?: NodeJS.ProcessEnv;
  /** Keep the repository's hooks: only for a write the user approved that depends on them (push). */
  readonly hooks?: boolean;
  /**
   * Take and give back files byte for byte. Without it a command that writes content fails
   * where it would need a filter, instead of storing or checking out unfiltered content.
   */
  readonly raw?: boolean;
}

const exec = promisify(execFile);
const CONFIG_LIMITS = { encoding: "utf8", timeout: 10_000, maxBuffer: 4 * 1024 * 1024 } as const;
const FIXED = [
  "core.fsmonitor=false",
  "core.pager=cat",
  "log.showSignature=false",
  // A second git inside a nested repository would read that repository's own config.
  "diff.ignoreSubmodules=dirty",
  "diff.submodule=short",
  "submodule.recurse=false",
  "fetch.recurseSubmodules=false",
  "push.recurseSubmodules=no",
  "status.submoduleSummary=false",
  "protocol.ext.allow=never",
  "gc.auto=0",
  "maintenance.auto=false",
];
/** Commands that may start a second git inside a nested repository, which reads its config. */
const NESTING = new Set([
  "add",
  "apply",
  "checkout",
  "cherry-pick",
  "commit",
  "merge",
  "mv",
  "pull",
  "rebase",
  "reset",
  "restore",
  "revert",
  "rm",
  "stash",
  "switch",
  "worktree",
]);
const DIFFS = new Set(["diff", "diff-files", "diff-index", "diff-tree", "log", "show"]);
const READS = new Set([...DIFFS, "blame", "grep", "ls-files", "status"]);
/** Commands that reach a remote only to fill in a partial clone. */
const OFFLINE = new Set([
  ...READS,
  ...[...NESTING].filter((command) => command !== "pull"),
  "branch",
  "cat-file",
  "check-ignore",
  "config",
  "for-each-ref",
  "merge-base",
  "rev-list",
  "rev-parse",
  "symbolic-ref",
]);
/** What makes a repository a partial clone, whose missing content git fetches on demand. */
const PARTIAL = /^(?:extensions\.partialclone|remote\..*\.(?:promisor|partialclonefilter))$/su;
/** The filter `git lfs install` writes: the program comes from the PATH, so it stays on. */
const LFS = new Map([
  ["clean", "git-lfs clean -- %f"],
  ["smudge", "git-lfs smudge -- %f"],
  ["process", "git-lfs filter-process"],
]);
/** Program settings git needs a value for: the repository's is replaced by the user's, or this. */
const RESTORED: Readonly<Record<string, string>> = {
  "core.alternaterefscommand": "true",
  "core.askpass": "",
  "core.editor": "false",
  "diff.external": "",
  "core.sshcommand": "ssh",
  "gpg.openpgp.program": "gpg",
  "gpg.program": "gpg",
  "gpg.ssh.defaultkeycommand": "",
  "gpg.ssh.program": "ssh-keygen",
  "gpg.x509.program": "gpgsm",
  "sequence.editor": "false",
};
/** One list in git, whichever of these keys adds to it, and an empty value clears all of it. */
const HELPERS = /^credential\.(?:.*\.)?helper$/su;
/** git keeps the first of these it reads: a later setting cannot take the repository's back. */
const FIRST_WINS = /^(?:core\.gitproxy|remote\..*\.(?:uploadpack|receivepack))$/su;
/** A remote's address that is a folder on this machine: git's rule, no colon before a slash. */
const LOCAL = /^(?:file:\/\/|[^:/]*(?:\/|$)|[A-Za-z]:[\\/])/u;
/** The receiving end of such a push, with the programs that folder's own settings name off. */
const SAFE_RECEIVE = [
  "git",
  ...[
    "core.hooksPath=/dev/null",
    "core.alternateRefsCommand=true",
    // Updating the folder's checkout would run its filters.
    "receive.denyCurrentBranch=refuse",
    "receive.autogc=false",
  ].flatMap((setting) => ["-c", setting]),
  "receive-pack",
].join(" ");
/** The name between the dots may be empty: git accepts that too. */
const DRIVER = /^(filter|diff|merge|hook)\.(.*)\.([a-z]+)$/su;

/** Git was not started: a caller must not read this as "no repository here". */
export class GitRefused extends Error {}

/** Git is not started at all where its programs cannot be switched off. */
function refuse(reason: string): never {
  throw new GitRefused(`SyPi does not run git here: ${reason}`);
}

/** Refuses text that lost bytes when it was read: handed back to git it would name something else. */
function exact(text: string): string {
  if (text.includes("\uFFFD")) refuse(`a git setting or path is not valid UTF-8 (${text})`);
  return text;
}

interface Entry {
  readonly repository: boolean;
  readonly key: string;
  readonly value: string;
}

function entries(listed: string): Entry[] {
  const fields = listed.split("\0");
  const found: Entry[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const scope = fields[at] ?? "";
    const pair = fields[at + 1] ?? "";
    const end = pair.indexOf("\n");
    found.push({
      repository: scope === "local" || scope === "worktree",
      key: end === -1 ? pair : pair.slice(0, end),
      value: end === -1 ? "true" : pair.slice(end + 1),
    });
  }
  return found;
}

/** The settings that switch off every program `listed` (`git config --list`) names. */
function overrides(all: readonly Entry[], options: SafeGitOptions, command: string) {
  const write = !READS.has(command);
  const offline = OFFLINE.has(command) && !all.some((entry) => PARTIAL.test(entry.key));
  /** Whether every address of `remote` is a folder: a server gets no command line of ours. */
  const folder = (remote: string) =>
    all.every(
      ({ key, value }) =>
        (key !== `remote.${remote}.url` && key !== `remote.${remote}.pushurl`) || LOCAL.test(value),
    );
  const set: [key: string, value: string][] = [];
  const skipped = new Set<string>();
  // git-lfs itself runs programs these name, so a repository that sets one loses the exemption.
  const lfsRewired = all.some(
    (entry) => entry.repository && /^lfs\.(?:customtransfer|extension)\./u.test(entry.key),
  );
  const drivers = new Map<string, { kind: string; name: string; entries: Entry[] }>();
  const restore = new Set<string>();
  for (const entry of all) {
    const driver = DRIVER.exec(entry.key);
    if (driver) {
      const [, kind = "", name = ""] = driver;
      const id = `${kind}.${name}`;
      const found = drivers.get(id) ?? { kind, name, entries: [] };
      found.entries.push(entry);
      drivers.set(id, found);
    } else if (entry.repository) {
      if (FIRST_WINS.test(entry.key)) {
        if (offline) continue;
        refuse(`the repository sets ${entry.key}`);
      }
      const remote = /^remote\.(.*)\.(?:url|pushurl)$/su.exec(entry.key);
      // Pushing to a folder runs git there: its programs are switched off too.
      if (remote?.[1] !== undefined && folder(remote[1]))
        set.push([`remote.${remote[1]}.receivepack`, SAFE_RECEIVE]);
      else if (entry.key in RESTORED) restore.add(entry.key);
    }
  }
  for (const key of restore) {
    const own = all.findLast((entry) => !entry.repository && entry.key === key);
    set.push([key, own?.value ?? RESTORED[key] ?? ""]);
  }
  if (all.some((entry) => entry.repository && HELPERS.test(entry.key))) {
    set.push(["credential.helper", ""]);
    for (const { repository, key, value } of all)
      if (!repository && HELPERS.test(key)) set.push([key, value]);
  }
  for (const [id, { kind, name, entries: found }] of drivers) {
    const theirs = (variable: string) =>
      found.some((entry) => entry.repository && entry.key === `${id}.${variable}`);
    const own = (variable: string) =>
      found.findLast((entry) => !entry.repository && entry.key === `${id}.${variable}`)?.value;
    /** Puts the user's value back where the repository sets `variable`. */
    const restoreOwn = (variable: string, neutral: string) => {
      if (theirs(variable)) set.push([`${id}.${variable}`, own(variable) ?? neutral]);
    };
    if (kind === "filter") {
      const rewired = name === "lfs" && lfsRewired;
      const replaced = ["clean", "smudge", "process"].filter(
        (variable) =>
          rewired ||
          found.some(
            (entry) =>
              entry.repository &&
              entry.key === `${id}.${variable}` &&
              !(name === "lfs" && LFS.get(variable) === entry.value),
          ),
      );
      if (replaced.length === 0) continue;
      const mine = (variable: string) => (rewired ? "" : (own(variable) ?? ""));
      for (const variable of replaced) set.push([`${id}.${variable}`, mine(variable)]);
      // Without a filter of the user's own, the files this one covers cannot be converted.
      if (["clean", "smudge", "process"].every((variable) => !mine(variable))) {
        set.push([`${id}.required`, write && !options.raw ? "true" : "false"]);
        if (found.some((entry) => entry.repository)) skipped.add(name);
      }
    } else if (kind === "diff") {
      restoreOwn("command", "");
      restoreOwn("textconv", "");
    } else if (kind === "merge") {
      // An empty driver would "succeed" and keep one side; a failing one reports a conflict.
      restoreOwn("driver", "false");
    } else if (!options.hooks || found.some((entry) => entry.repository))
      set.push([`${id}.enabled`, "false"]);
  }
  return { set, skipped: [...skipped] };
}

/** Splits `args` at the subcommand: global options before it decide which repository is read. */
function split(args: readonly string[]) {
  let at = 0;
  while (at < args.length && args[at]?.startsWith("-"))
    at += args[at] === "-c" || args[at] === "-C" ? 2 : 1;
  return { global: args.slice(0, at), command: args[at] ?? "", rest: args.slice(at + 1) };
}

function environment(options: SafeGitOptions, read: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...(options.env ?? process.env),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_PAGER: "cat",
    GIT_TERMINAL_PROMPT: "0",
  };
  delete env["GIT_EXTERNAL_DIFF"];
  // A partial clone would otherwise fetch, through whatever its remote names, to answer a read.
  if (read) env["GIT_NO_LAZY_FETCH"] = "1";
  return env;
}

const listing = (global: readonly string[]) => [
  ...global,
  "-c",
  "core.fsmonitor=false",
  "config",
  "--list",
  "--show-scope",
  "--null",
];

const COMMON_DIR = ["rev-parse", "--path-format=absolute", "--git-common-dir"];

/** The linked worktrees from git's own records: `worktree list -z` needs git 2.36. */
function linkedWorktrees(common: string): string[] {
  const records = join(common, "worktrees");
  if (!existsSync(records)) return [];
  return readdirSync(records).flatMap((name) => {
    const record = join(records, name, "gitdir");
    if (!existsSync(record)) return [];
    const link = exact(readFileSync(record, "utf8").replace(/\r?\n$/u, ""));
    return [dirname(resolvePath(records, name, link))];
  });
}

const gitlinks = (global: readonly string[]) => [
  ...global.filter((option) => option !== "--literal-pathspecs"),
  "-c",
  "core.fsmonitor=false",
  "ls-files",
  "--stage",
  "-z",
  "--",
  ":/",
];
const LINKS_LIMITS = { ...CONFIG_LIMITS, maxBuffer: 256 * 1024 * 1024 } as const;
function prepare(args: readonly string[], options: SafeGitOptions, found: Entry[]): SafeGit {
  const { global, command, rest } = split(args);
  const read = READS.has(command);
  const { set, skipped } = overrides(found, options, command);
  const env = environment(options, read);
  if (command === "push" && !options.hooks) {
    // A folder's own settings can name programs for a push it receives, and nothing sent from here
    // switches all of them off: git itself, which knows where the push ends up, refuses it.
    set.push(["protocol.file.allow", "never"]);
    // This variable outranks the setting.
    const allowed = env["GIT_ALLOW_PROTOCOL"];
    if (allowed !== undefined)
      env["GIT_ALLOW_PROTOCOL"] = allowed
        .split(":")
        .filter((name) => name !== "file")
        .join(":");
  }
  // `--config-env` splits at the last `=`, so a driver name cannot smuggle a value in; a git
  // too old to know it fails instead of running unprotected.
  const dynamic = set.map(([key, value], index) => {
    env[`SYPI_GIT_CONFIG_${index}`] = exact(value);
    return `--config-env=${exact(key)}=SYPI_GIT_CONFIG_${index}`;
  });
  const flags = [
    ...(DIFFS.has(command) ? ["--no-ext-diff", "--no-textconv"] : []),
    ...(command === "blame" ? ["--no-textconv"] : []),
    // A repository's per-submodule setting outranks the one above; only the flag beats it.
    ...(command === "fetch" || command === "pull" ? ["--no-recurse-submodules"] : []),
    ...(DIFFS.has(command) || command === "status" ? ["--ignore-submodules=dirty"] : []),
  ];
  return {
    args: [
      "--no-pager",
      "--no-optional-locks",
      ...[...FIXED, ...(options.hooks ? [] : ["core.hooksPath=/dev/null"])].flatMap((setting) => [
        "-c",
        setting,
      ]),
      ...global,
      ...dynamic,
      command,
      ...flags,
      ...rest,
    ],
    env,
    skipped,
  };
}

/** One git call that only reads settings or the index, and its output limit. */
type Query = readonly [
  argv: string[],
  limits: typeof CONFIG_LIMITS | typeof LINKS_LIMITS,
  /** Asks about another repository than the command's own. */
  elsewhere?: boolean,
];

/** `env` as git hands it to a second git in another repository. */
function elsewhereEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const {
    GIT_DIR: _dir,
    GIT_WORK_TREE: _tree,
    GIT_INDEX_FILE: _index,
    GIT_COMMON_DIR: _common,
    ...rest
  } = env;
  return rest;
}

/** The paths of a list of `-C <path>` options. */
const folders = (moves: readonly string[]) => moves.filter((_, at) => at % 2 === 1);
/** What a second git, in another folder, could run that the outer settings do not switch off. */
const nested = (config: readonly Entry[]) =>
  config.filter(
    ({ repository, key }) =>
      repository && (/^(?:filter|lfs)\./u.test(key) || FIRST_WINS.test(key) || PARTIAL.test(key)),
  );

/** The reads `safeGit` needs, answered by the caller; a failed read is thrown back in. */
function* discover(
  cwd: string,
  args: readonly string[],
  options: SafeGitOptions,
): Generator<Query, SafeGit, string> {
  const { global, command, rest } = split(args);
  const found = entries(yield [listing(global), CONFIG_LIMITS]);
  const adds = command === "worktree" && rest[0] === "add";
  // Such a file is read only once git is inside the new worktree, so it is not listed here.
  const later = adds
    ? found.find((entry) => entry.repository && /^includeif\.(?:gitdir|onbranch)/u.test(entry.key))
    : undefined;
  if (later) refuse(`a new worktree could read more settings, through ${later.key}`);
  // A nested repository's filters are the only programs of its own that a second git would run.
  if (NESTING.has(command)) {
    // `--git-dir` and `--work-tree` would keep every nested read on the outer repository.
    const moves = global.filter((_, at) => global[at] === "-C" || global[at - 1] === "-C");
    const pending = [{ links: global, at: moves }];
    // Removing a worktree runs `git status` inside it, under that worktree's own settings, and
    // git takes several spellings for which one: all of them are read.
    if (command === "worktree" && rest[0] === "remove") {
      const common = yield [
        [...global, "-c", "core.fsmonitor=false", ...COMMON_DIR],
        CONFIG_LIMITS,
      ];
      for (const path of linkedWorktrees(exact(common.replace(/\r?\n$/u, "")))) {
        if (!existsSync(path)) continue;
        const there = [...moves, "-C", path];
        found.push(...nested(entries(yield [listing(there), CONFIG_LIMITS, true])));
        pending.push({ links: there, at: there });
      }
    }
    for (const { links, at } of pending) {
      let listed: string;
      try {
        listed = yield [gitlinks(links), LINKS_LIMITS, links !== global];
      } catch {
        // Outside a repository there is nothing nested, and the command reports that itself.
        continue;
      }
      for (const line of listed.split("\0")) {
        if (!line.startsWith("160000 ")) continue;
        const inner = [...at, "-C", exact(line.slice(line.indexOf("\t") + 1))];
        // Only a checked-out repository has settings of its own for git to enter.
        if (!existsSync(resolvePath(cwd, ...folders(inner), ".git"))) continue;
        found.push(...nested(entries(yield [listing(inner), CONFIG_LIMITS, true])));
        pending.push({ links: inner, at: inner });
      }
    }
  }
  return prepare(args, options, found);
}

/** How to run `git <args>` in `cwd` without running a program its settings name. */
export async function safeGit(
  cwd: string,
  args: readonly string[],
  options: SafeGitOptions = {},
): Promise<SafeGit> {
  const own = environment(options, true);
  const steps = discover(cwd, args, options);
  let step = steps.next();
  while (!step.done) {
    const [argv, limits, elsewhere] = step.value;
    const env = elsewhere ? elsewhereEnv(own) : own;
    try {
      step = steps.next((await exec("git", argv, { ...limits, cwd, env })).stdout);
    } catch (error) {
      step = steps.throw(error);
    }
  }
  return step.value;
}

export function safeGitSync(
  cwd: string,
  args: readonly string[],
  options: SafeGitOptions = {},
): SafeGit {
  const own = environment(options, true);
  const steps = discover(cwd, args, options);
  let step = steps.next();
  while (!step.done) {
    const [argv, limits, elsewhere] = step.value;
    const env = elsewhere ? elsewhereEnv(own) : own;
    try {
      step = steps.next(
        execFileSync("git", argv, { ...limits, cwd, env, stdio: ["ignore", "pipe", "ignore"] }),
      );
    } catch (error) {
      step = steps.throw(error);
    }
  }
  return step.value;
}
