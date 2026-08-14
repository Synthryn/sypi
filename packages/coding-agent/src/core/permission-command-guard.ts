/**
 * Core semantic Bash command guard.
 *
 * Matches normalized commands against destructive intents regardless of flag
 * order or obfuscation: `rm -rf` on risky paths, `git push --force`, history
 * rewrite, `git clean -f`, disk wipes, recursive chmod/chown, `curl … | sh`,
 * writes aimed at credential and persistence files. Shell parsing and wrapper
 * removal stay in permission-command-normalizer.ts so this module owns the
 * guard decision boundary.
 *
 * The guard reports two severities because callers need different answers from one pass.
 * `floor` is the catastrophic floor: no ruleset, not even a blanket allow, may
 * wave it through. `warn` raises the approval prompt's danger banner and blocks
 * every fast path, but a ruleset that says allow still allows — it marks a
 * command the guard could not vouch for, not one it proved dangerous.
 *
 * The guard reads a command line, so indirection through a file is invisible:
 * command line, so indirection through a file is invisible to it: `./deploy.sh`,
 * `source ./x`, a shell alias or function, and a binary copied under a new name
 * all present as an unremarkable argv. Nothing here should be read as covering
 * them. Write containment is also outside this module. It flags a write
 * aimed at a sensitive target, but bounding writes to the workspace belongs to
 * sypi-sandbox, which holds a kernel boundary this parser cannot.
 */
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import {
  DOWNLOADERS,
  SHELLS,
  commandBase,
  normalize,
  type SimpleCommand,
} from "./permission-command-normalizer.ts";
import {
  isHomeSubtreePath,
  isExternalMutationPath,
  isRiskyPath,
  isSensitiveWriteTarget,
} from "./permission-command-guard-paths.ts";
import { commandGlobMatches } from "./permission-rules.ts";
import { scanOpaqueSyntax, type OpaqueShellReason } from "./permission-command-tokenizer.ts";

export { commandBase, normalize, type SimpleCommand };
export { isExternalMutationPath, isHomeSubtreePath, isRiskyPath, isSensitiveWriteTarget };
export type { Connector, OpaqueShellReason } from "./permission-command-tokenizer.ts";

/**
 * `floor` denies regardless of ruleset; `warn` only escalates the prompt. See
 * the module header for why the distinction is load-bearing.
 */
export type GuardSeverity = "floor" | "warn";

export interface GuardHit {
  /** Pattern id (built-in or custom) — disable per profile via guard config. */
  id: string;
  /** Human-readable danger description. */
  reason: string;
  /** The normalized command, or the original opaque input. */
  command: string;
  severity: GuardSeverity;
}

/** Interpreters that execute their stdin when piped into. */
const PIPE_SHELLS = new Set([...SHELLS, "python", "python2", "python3", "perl", "ruby", "node"]);

// ---------------------------------------------------------------------------
// Destructive-intent patterns
// ---------------------------------------------------------------------------

/** Combined short-flag characters (`-rf` → r,f); stops at `--`. */
function flagChars(args: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const a of args) {
    if (a === "--") break;
    if (/^-[A-Za-z0-9]+$/.test(a)) for (const c of a.slice(1)) set.add(c);
  }
  return set;
}

/** Long flags with any `=value` stripped; stops at `--`. */
function longFlags(args: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const a of args) {
    if (a === "--") break;
    if (a.startsWith("--")) set.add(a.split("=")[0] ?? a);
  }
  return set;
}

/** Non-flag arguments (everything after a `--` separator counts). */
function positionals(args: readonly string[]): string[] {
  const out: string[] = [];
  let sepSeen = false;
  for (const a of args) {
    if (!sepSeen && a === "--") {
      sepSeen = true;
      continue;
    }
    if (!sepSeen && a.startsWith("-") && a !== "-") continue;
    out.push(a);
  }
  return out;
}

/** Git subcommand after global options like `-C <path>` / `-c k=v`. */
function gitSubcommand(argv: readonly string[]): { sub: string | undefined; rest: string[] } {
  let i = 1;
  while (i < argv.length) {
    const a = argv[i];
    if (a === undefined) break;
    if (a === "-C" || a === "-c") {
      i += 2;
      continue;
    }
    if (a.startsWith("-")) {
      i += 1;
      continue;
    }
    return { sub: a, rest: argv.slice(i + 1) };
  }
  return { sub: undefined, rest: [] };
}

/**
 * Strips git's global flags so a deny glob like `git push**` still matches a
 * flag-prefixed invocation such as `git -c core.editor=x push`.
 */
export function canonicalCommandText(cmd: SimpleCommand): string {
  if (cmd.argv[0] !== "git") return cmd.text;
  const { sub, rest } = gitSubcommand(cmd.argv);
  if (sub === undefined) return cmd.text;
  return rest.length > 0 ? `git ${sub} ${rest.join(" ")}` : `git ${sub}`;
}

/**
 * Values of every `-f value` / `--flag=value` / `-fvalue` form present. All of
 * them, not the first: one flag masking a later one is how a target goes
 * unread.
 */
function flagValues(args: readonly string[], flags: readonly string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    for (const flag of flags) {
      if (arg === flag) {
        const value = args[i + 1];
        if (value !== undefined) values.push(value);
      } else if (arg.startsWith(`${flag}=`)) values.push(arg.slice(flag.length + 1));
      else if (flag.length === 2 && arg.length > 2 && arg.startsWith(flag))
        values.push(arg.slice(2));
    }
  }
  return values;
}

/**
 * Writers that take their destination as an argument, grouped by destination
 * position. The sensitive-write floor reads this roster beside the
 * redirect targets, so appending to `~/.ssh/authorized_keys` gets the same
 * answer whether `tee -a` or `>>` delivers it.
 *
 * The grouping is what keeps the floor off reads: for `tee` and friends every
 * operand is written, while `cp`/`mv` write only their last one, and flagging
 * their sources would deny `cp ~/.ssh/config /tmp/x`, which writes nothing
 * guarded. Commands that merely touch a guarded file through their own config
 * surface (`git config --global`, `npm config set`, `ssh-keygen -f`) are out:
 * the floor is for a path the caller named as a destination.
 */
const OPERAND_WRITERS: ReadonlySet<string> = new Set(["tee", "sponge", "truncate"]);
/** `SOURCE… DEST` writers — only the last operand, or `-t`'s directory. */
const DESTINATION_WRITERS: ReadonlySet<string> = new Set(["cp", "mv", "install", "ln", "rsync"]);
const TARGET_DIRECTORY_FLAGS = ["-t", "--target-directory"];
/** Downloader flags naming where the response lands, per spelling: curl's `-O`
 * takes no value (it reuses the remote name), while wget's is the output path. */
const CURL_OUTPUT_FLAGS = ["-o", "--output", "--output-dir"];
const WGET_OUTPUT_FLAGS = ["-O", "--output-document", "-o", "--output-file"];
/** `sed -i` / `-i.bak` / `--in-place` — the operands are rewritten in place. */
const SED_IN_PLACE = /^--in-place(?:=|$)|^-[A-Za-z]*i/;

/** Paths a command writes because its argv named them, redirects aside. */
function argumentWriteTargets(argv: readonly string[]): string[] {
  const name = commandBase(argv[0]);
  const args = argv.slice(1);
  if (name === "dd") {
    return args.filter((a) => a.startsWith("of=")).map((a) => a.slice("of=".length));
  }
  if (OPERAND_WRITERS.has(name)) return positionals(args);
  if (name === "sed") return args.some((a) => SED_IN_PLACE.test(a)) ? positionals(args) : [];
  if (DESTINATION_WRITERS.has(name)) {
    const directories = flagValues(args, TARGET_DIRECTORY_FLAGS);
    if (directories.length > 0) return directories;
    const operands = positionals(args);
    // One operand is a link or copy into the current directory, not into it.
    return operands.length < 2 ? [] : operands.slice(-1);
  }
  if (DOWNLOADERS.has(name)) {
    return flagValues(args, name === "curl" ? CURL_OUTPUT_FLAGS : WGET_OUTPUT_FLAGS);
  }
  return [];
}

const DIRECTORY_COMMANDS = new Set(["cd", "chdir", "pushd", "push-location", "set-location", "sl"]);
const EXTERNAL_MUTATION_COMMANDS = new Set([
  "aria2c",
  "chmod",
  "chgrp",
  "chown",
  "cp",
  "curl",
  "dd",
  "fetch",
  "install",
  "ln",
  "mkdir",
  "mkfifo",
  "mknod",
  "mktemp",
  "mv",
  "rm",
  "rsync",
  "sed",
  "shred",
  "sponge",
  "tee",
  "touch",
  "truncate",
  "unlink",
  "wget",
]);
const PATH_MUTATION_TOOLS = new Set(["edit", "patch", "write"]);

function mutationTargets(argv: readonly string[], redirectTargets: readonly string[]): string[] {
  const name = commandBase(argv[0]);
  const args = argv.slice(1);
  const targets = [...redirectTargets];
  if (!EXTERNAL_MUTATION_COMMANDS.has(name)) return targets;
  if (name === "rm" || name === "mkdir" || name === "mkfifo" || name === "mknod") {
    targets.push(...positionals(args));
  } else if (name === "chmod") {
    const operands = positionals(args);
    const first = operands[0] ?? "";
    targets.push(...(/^(?:[0-7]+|[ugoa]*[+-=])/.test(first) ? operands.slice(1) : operands));
  } else if (name === "chown" || name === "chgrp") {
    targets.push(...positionals(args).slice(1));
  } else if (name === "mv" || name === "cp" || name === "install" || name === "ln") {
    targets.push(...argumentWriteTargets(argv));
  } else if (name === "touch" || name === "mktemp" || name === "shred" || name === "unlink") {
    targets.push(...positionals(args));
  } else {
    targets.push(...argumentWriteTargets(argv));
  }
  return targets;
}

function hasUnknownDirectorySyntax(target: string): boolean {
  return ["$", "`", "(", "*", "?", "{", "}", "[", "]"].some((character) =>
    target.includes(character),
  );
}

function isUnknownDirectoryPath(target: string): boolean {
  return target === "-" || target.startsWith("+") || isExternalMutationPath(target);
}

function unknownDirectoryTarget(argv: readonly string[]): string | undefined {
  const name = commandBase(argv[0]);
  const args = argv.slice(1);
  if (DIRECTORY_COMMANDS.has(name)) {
    const target = positionals(args)[0];
    if (target === undefined) return "(no directory was specified)";
    if (isUnknownDirectoryPath(target) || hasUnknownDirectorySyntax(target)) return target;
    return undefined;
  }
  if (name !== "git") return undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "-C" || argument === "--git-dir" || argument === "--work-tree") {
      const target = args[index + 1];
      if (target === undefined) return "(no directory was specified)";
      if (isUnknownDirectoryPath(target) || hasUnknownDirectorySyntax(target)) return target;
      index += 1;
      continue;
    }
    if (argument?.startsWith("--git-dir=") || argument?.startsWith("--work-tree=")) {
      const target = argument.slice(argument.indexOf("=") + 1);
      if (isUnknownDirectoryPath(target) || target.includes("("))
        return target === "" ? "(empty directory)" : target;
    }
  }
  return undefined;
}

function opaqueReasonText(reasons: readonly OpaqueShellReason[]): string {
  return reasons.length === 1 ? (reasons[0] ?? "unknown syntax") : reasons.join(", ");
}

interface BuiltinPattern {
  id: string;
  severity: GuardSeverity;
  test: (cmd: SimpleCommand, all: readonly SimpleCommand[], index: number) => string | undefined;
}

/** `rm` with both recursion and force, whatever the flag spelling. */
function isRecursiveForce(args: readonly string[]): boolean {
  const shorts = flagChars(args);
  const longs = longFlags(args);
  const recursive = shorts.has("r") || shorts.has("R") || longs.has("--recursive");
  return recursive && (shorts.has("f") || longs.has("--force"));
}

const BUILTIN_PATTERNS: readonly BuiltinPattern[] = [
  {
    id: "unresolved-command",
    severity: "floor",
    // Nesting or wrapper chaining past the analysis caps, or a wrapper spelling
    // whose real command cannot be located. Nothing legitimate reaches either,
    // and a command the guard cannot read is one no ruleset should be able to
    // vouch for either.
    test: (cmd) =>
      cmd.unresolved
        ? `the guard cannot read this to the command it would run (${cmd.text})`
        : undefined,
  },
  {
    id: "dynamic-command",
    severity: "floor",
    // `X=rm; $X -rf /`. The name that runs is not the name written down, so
    // every pattern below is matching the wrong string.
    test: (cmd) =>
      cmd.dynamicCommand && !cmd.downloadExec && !cmd.unresolved
        ? `the command name is produced at runtime (${cmd.argv[0] ?? "?"}), so it cannot be checked before it runs`
        : undefined,
  },
  {
    id: "unknown-directory",
    severity: "warn",
    test: (cmd) => {
      const target = unknownDirectoryTarget(cmd.argv);
      return target === undefined
        ? undefined
        : `the command changes to an unknown directory ${target}`;
    },
  },
  {
    id: "sensitive-write-redirect",
    severity: "floor",
    test: (cmd) => {
      const target = cmd.writeTargets.find(isSensitiveWriteTarget);
      return target === undefined ? undefined : `redirecting a write into "${target}"`;
    },
  },
  {
    id: "sensitive-write-command",
    severity: "floor",
    // The same files as the redirect floor above, reached the other way: the
    // destination is an argument, so it never becomes a `writeTargets` entry.
    // Targets piped in through `xargs` stay invisible either way, but the ones
    // written down in the argv are read whether or not stdin adds more.
    test: (cmd) => {
      const target = argumentWriteTargets(cmd.argv).find(isSensitiveWriteTarget);
      return target === undefined
        ? undefined
        : `${commandBase(cmd.argv[0])} writing into "${target}"`;
    },
  },
  {
    id: "external-path-mutation",
    severity: "warn",
    test: (cmd) => {
      const target = mutationTargets(cmd.argv, cmd.writeTargets).find(isExternalMutationPath);
      if (target === undefined) return undefined;
      if (commandBase(cmd.argv[0]) === "rm" && isRiskyPath(target)) return undefined;
      return `${commandBase(cmd.argv[0])} mutating an external or unresolved path "${target}"`;
    },
  },
  {
    id: "rm-recursive-home",
    severity: "warn",
    test: (cmd) => {
      if (commandBase(cmd.argv[0]) !== "rm" || cmd.viaXargs) return undefined;
      const args = cmd.argv.slice(1);
      if (!isRecursiveForce(args)) return undefined;
      const target = positionals(args).find(isHomeSubtreePath);
      return target === undefined ? undefined : `rm -rf on a home directory "${target}"`;
    },
  },
  {
    id: "rm-recursive-force",
    severity: "floor",
    test: (cmd) => {
      if (commandBase(cmd.argv[0]) !== "rm") return undefined;
      const args = cmd.argv.slice(1);
      if (longFlags(args).has("--no-preserve-root")) return "rm --no-preserve-root";
      if (!isRecursiveForce(args)) return undefined;
      if (cmd.viaXargs) return "rm -rf with targets piped from stdin (xargs)";
      const risky = positionals(args).find(isRiskyPath);
      return risky === undefined ? undefined : `rm -rf on risky path "${risky}"`;
    },
  },
  {
    id: "git-force-push",
    severity: "floor",
    test: (cmd) => {
      if (commandBase(cmd.argv[0]) !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub !== "push") return undefined;
      const force = flagChars(rest).has("f") || longFlags(rest).has("--force");
      return force ? "git push --force (remote history overwrite)" : undefined;
    },
  },
  {
    id: "git-push-remote-delete",
    severity: "floor",
    test: (cmd) => {
      if (commandBase(cmd.argv[0]) !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub !== "push") return undefined;
      const longs = longFlags(rest);
      if (longs.has("--delete") || flagChars(rest).has("d")) {
        return "git push --delete (removes a remote branch/ref)";
      }
      if (longs.has("--mirror")) return "git push --mirror (force-syncs, can delete remote refs)";
      // Deletion by refspec: a positional of the form `:ref` (empty source).
      if (positionals(rest).some((token) => token.startsWith(":"))) {
        return "git push :ref (deletes a remote ref)";
      }
      return undefined;
    },
  },
  {
    id: "git-hard-reset",
    severity: "floor",
    test: (cmd) => {
      if (commandBase(cmd.argv[0]) !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub !== "reset" || !longFlags(rest).has("--hard")) return undefined;
      return "git reset --hard (discards working tree + index)";
    },
  },
  {
    id: "git-clean-force",
    severity: "floor",
    test: (cmd) => {
      if (commandBase(cmd.argv[0]) !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub !== "clean") return undefined;
      const shorts = flagChars(rest);
      const longs = longFlags(rest);
      const force = shorts.has("f") || longs.has("--force");
      const dryRun = shorts.has("n") || longs.has("--dry-run");
      return force && !dryRun ? "git clean --force (deletes untracked files)" : undefined;
    },
  },
  {
    id: "git-history-rewrite",
    severity: "floor",
    test: (cmd) => {
      const name = commandBase(cmd.argv[0]);
      if (name === "git-filter-repo") return "git filter-repo (history rewrite)";
      if (name !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub === "filter-branch" || sub === "filter-repo") return `git ${sub} (history rewrite)`;
      if (sub === "reflog" && rest.includes("expire"))
        return "git reflog expire (destroys reflog safety net)";
      return undefined;
    },
  },
  {
    id: "chmod-recursive",
    severity: "floor",
    test: (cmd) => {
      if (commandBase(cmd.argv[0]) !== "chmod") return undefined;
      const args = cmd.argv.slice(1);
      const recursive = flagChars(args).has("R") || longFlags(args).has("--recursive");
      return recursive ? "chmod -R (recursive permission change)" : undefined;
    },
  },
  {
    id: "chown-recursive",
    severity: "floor",
    test: (cmd) => {
      const name = commandBase(cmd.argv[0]);
      if (name !== "chown" && name !== "chgrp") return undefined;
      const args = cmd.argv.slice(1);
      const recursive = flagChars(args).has("R") || longFlags(args).has("--recursive");
      return recursive ? `${name} -R (recursive ownership change)` : undefined;
    },
  },
  {
    id: "disk-destroy",
    severity: "floor",
    test: (cmd) => {
      const name = commandBase(cmd.argv[0]);
      if (name.startsWith("mkfs")) return `${name} (filesystem format)`;
      if (name === "wipefs") return "wipefs (wipes filesystem signatures)";
      if (name === "dd" && cmd.argv.some((a) => a.startsWith("of=/dev/"))) {
        return "dd writing to a raw device";
      }
      if (name === "diskutil") {
        const sub = (cmd.argv[1] ?? "").toLowerCase();
        const destructive = [
          "erasedisk",
          "erasevolume",
          "secureerase",
          "zerodisk",
          "reformat",
          "partitiondisk",
        ];
        if (destructive.includes(sub)) return `diskutil ${cmd.argv[1] ?? ""} (disk erase)`;
      }
      if (name === "shred" && positionals(cmd.argv.slice(1)).some((p) => p.startsWith("/dev/"))) {
        return "shred on a raw device";
      }
      return undefined;
    },
  },
  {
    id: "curl-pipe-shell",
    severity: "floor",
    test: (cmd, all, index) => {
      if (cmd.connector !== "|") return undefined;
      if (!PIPE_SHELLS.has(commandBase(cmd.argv[0]))) return undefined;
      let i = index;
      while (i > 0 && all[i]?.connector === "|") {
        i -= 1;
        const up = all[i];
        if (up !== undefined && DOWNLOADERS.has(commandBase(up.argv[0]))) {
          return `piping ${commandBase(up.argv[0])} output into ${commandBase(cmd.argv[0])}`;
        }
      }
      return undefined;
    },
  },
  {
    id: "download-exec",
    severity: "floor",
    test: (cmd) =>
      cmd.downloadExec ? "executing the output of a network download ($(curl …))" : undefined,
  },
];

// ---------------------------------------------------------------------------
// Per-profile guard configuration
// ---------------------------------------------------------------------------

export const GUARD_CONFIG_SCHEMA = Type.Object({
  /** Built-in (or custom) pattern ids to turn off. */
  disabled: Type.Optional(Type.Array(Type.String())),
  /** Extra patterns: command glob matched against each normalized command. */
  custom: Type.Optional(Type.Array(Type.Object({ id: Type.String(), pattern: Type.String() }))),
});

export type GuardConfig = Static<typeof GUARD_CONFIG_SCHEMA>;

/** Validate configuration supplied by the state-owning compatibility layer. */
export function isGuardConfig(value: unknown): value is GuardConfig {
  return Check(GUARD_CONFIG_SCHEMA, value);
}

/** Guard hit for shell syntax the semantic normalizer cannot vouch for. */
export function opaqueGuardHits(command: string): GuardHit[] {
  const reasons = scanOpaqueSyntax(command);
  if (reasons.length === 0) return [];
  return [
    {
      id: "opaque-shell",
      reason: `opaque shell syntax (${opaqueReasonText(reasons)}) requires explicit authorization`,
      command: command.trim(),
      severity: "warn",
    },
  ];
}

/** Guard hit for file-tool targets that cannot be proven project-local. */
export function externalPathMutationHit(
  tool: string,
  path: string | undefined,
): GuardHit | undefined {
  if (!PATH_MUTATION_TOOLS.has(tool) || path === undefined || !isExternalMutationPath(path)) {
    return undefined;
  }
  return {
    id: "external-path-mutation",
    reason: `${tool} mutating an external or unresolved path "${path}"`,
    command: path,
    severity: "warn",
  };
}

/** Run the destructive-intent patterns over normalized commands. */
export function runGuard(commands: readonly SimpleCommand[], config: GuardConfig): GuardHit[] {
  const disabled = new Set(config.disabled ?? []);
  const hits: GuardHit[] = [];
  commands.forEach((cmd, index) => {
    if (cmd.argv.length === 0) return;
    for (const pattern of BUILTIN_PATTERNS) {
      if (disabled.has(pattern.id)) continue;
      const reason = pattern.test(cmd, commands, index);
      if (reason !== undefined) {
        hits.push({ id: pattern.id, reason, command: cmd.text, severity: pattern.severity });
      }
    }
    for (const custom of config.custom ?? []) {
      if (disabled.has(custom.id)) continue;
      if (commandGlobMatches(custom.pattern, cmd.text)) {
        hits.push({
          id: custom.id,
          reason: `matches guarded pattern "${custom.pattern}"`,
          command: cmd.text,
          // A pattern the user wrote down themselves is a decision, not a guess.
          severity: "floor",
        });
      }
    }
  });
  return hits;
}

/** Convenience: normalize + run the guard in one call. */
export function inspectCommand(command: string, config: GuardConfig): GuardHit[] {
  return [...runGuard(normalize(command), config), ...opaqueGuardHits(command)];
}
