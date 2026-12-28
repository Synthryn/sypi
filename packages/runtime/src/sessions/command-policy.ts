import { isRecord } from "../../../protocol/src/value-guards.ts";
import { DENIED_PATH_REASON, isDeniedPath } from "../tools/denied-paths.ts";
import { accessSync, constants as fsConstants, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, relative, resolve, sep } from "node:path";
import { matchedDenyPattern } from "../commands/command-deny.ts";
import {
  commandPieces,
  rulePieces,
  resolveProgram,
  runPieces,
  shellScript,
  splitAndChain,
  UNRECOGNISED_WRAPPER,
} from "../commands/compound-command.ts";
import type { CommandAction } from "../commands/command-approval.ts";
import type { AuthoritySnapshot } from "../permissions/grants.ts";
import {
  commandConsentSelectors,
  type GrantClaim,
  type GrantEnforcement,
} from "../service/grants.ts";
import { criticalCommandReason } from "../commands/critical-command.ts";
import { sandboxRefusal } from "../commands/sandbox.ts";
import {
  commandShell,
  networkPath,
  NO_GIT_BASH,
  programName,
  runsWindows,
  startsWsl,
  windowsEnvironment,
  windowsProgramName,
} from "../commands/command-platform.ts";
import { gitGuardRefusal, type GitGuardConfig } from "../commands/git-guard.ts";
import {
  normalizeCommandReviewCriteria,
  normalizeCommandReviewerSelection,
} from "../commands/command-review.ts";
import { outputLimits } from "../artifacts/output-limits.ts";
import type {
  CapturedGrant,
  NormalizedLimits,
  RuntimeCommandApprovalOptions,
} from "./command-execution.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

/** Commands keep up to the stored-output limit per stream; the model sees less, see `modelCommandResult`. */
const defaultLimits = (): NormalizedLimits =>
  Object.freeze({
    deadlineMs: 30_000,
    maxStdoutBytes: outputLimits().maxBytes,
    maxStderrBytes: outputLimits().maxBytes,
    cleanupBudgetMs: 1_000,
    terminationGraceMs: 150,
  });
export const PRIVILEGE_ELEVATION_EXECUTABLES = new Set([
  "sudo",
  "sudoedit",
  "su",
  "doas",
  "pkexec",
  "run0",
]);
const MAX_CAPTURE_BYTES = 64 * 1024 * 1024;
const MAX_COMMAND_GRANTS = 128;

let commandTimeoutMax = 300;

/** Longest time limit, in seconds, one command call may ask for; set once at start. */
export function setCommandTimeoutMax(seconds: number): void {
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 300)
    throw new RangeError("command time ceiling must be 1 to 300 seconds");
  commandTimeoutMax = seconds;
}

/** The time limit a call asked for, lowered to the ceiling; the limit it would have had without asking is `fallbackMs`. */
export function callDeadlineMs(requestedSeconds: number | undefined, fallbackMs: number): number {
  return requestedSeconds === undefined
    ? fallbackMs
    : Math.min(requestedSeconds, commandTimeoutMax) * 1000;
}

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
/** Names that carry credentials never pass, whatever the user lists. */
const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE/iu;
const MAX_PASSED_VARIABLES = 64;
let passedVariables: readonly string[] = [];

/** Whether `names` is a list a command may inherit: up to 64 variable names, none that look like credentials. */
export function passableVariableNames(names: readonly string[]): boolean {
  return (
    names.length <= MAX_PASSED_VARIABLES &&
    names.every((name) => VARIABLE_NAME.test(name) && !CREDENTIAL_NAME.test(name))
  );
}

/** Names of host variables a model command inherits; set once at start. Commands otherwise start with none. */
export function setCommandEnvironmentPass(names: readonly string[]): void {
  if (!passableVariableNames(names)) {
    throw new TypeError(
      "passed variables must be up to 64 names that do not look like credentials",
    );
  }
  passedVariables = Object.freeze([...new Set(names)]);
}

function realDirectory(directory: string): string | undefined {
  try {
    return realpathSync.native(directory);
  } catch {
    return undefined;
  }
}

/** `path` without its relative entries and those inside the workspace: a repository must not choose which program a name runs. */
function searchPath(path: string, workspaceRoot: string | undefined): string {
  const root = workspaceRoot === undefined ? undefined : realDirectory(workspaceRoot);
  return path
    .split(delimiter)
    .filter((entry) => {
      const directory = isAbsolute(entry) ? realDirectory(entry) : undefined;
      if (directory === undefined) return false;
      if (root === undefined) return true;
      const inside = relative(root, directory);
      return inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
    })
    .join(delimiter);
}

/**
 * SyPi's own PATH without workspace directories, then the listed host variables that are set now (a
 * listed PATH is taken as it is); read as each command starts, so the host's current values apply.
 */
export function passedCommandEnvironment(
  workspaceRoot?: string,
  host: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const passed = windowsEnvironment(host);
  const path = searchPath(host["PATH"] ?? "", workspaceRoot);
  if (path !== "") passed["PATH"] = path;
  for (const name of passedVariables) {
    const value = host[name];
    if (value !== undefined && !value.includes("\0")) passed[name] = value;
  }
  return passed;
}
export interface CommandSafetySettings {
  /** Standing argv-prefix deny entries, program first, each optionally `prefix => reason`; checked before any grant or mode. */
  readonly deny: readonly string[];
  /** Argv-prefix patterns whose commands always go to a human, whatever a grant or mode says. */
  readonly ask: readonly string[];
  readonly gitGuard: GitGuardConfig;
  /** Check `sh|bash|zsh -c 'a && b'` piece by piece against grants. */
  readonly splitAnd: boolean;
}

let commandSafetySettings: CommandSafetySettings = Object.freeze({
  deny: [],
  ask: [],
  gitGuard: Object.freeze({ enabled: false, allow: [], deny: [] }),
  splitAnd: false,
});

/** Installs the process-wide command safety settings; set once at start. */
export function setCommandSafety(settings: Partial<CommandSafetySettings>): void {
  commandSafetySettings = Object.freeze({ ...commandSafetySettings, ...settings });
}

function commandSplitAnd(): boolean {
  return commandSafetySettings.splitAnd;
}

/**
 * The grants that may answer for `action`: a "positions" grant is left out when a path it widens goes
 * through a symlink or does not resolve, so the file read is not the one the pattern names.
 */
function grantsStayingInFolder(
  authority: AuthoritySnapshot,
  { argv, cwd }: CommandAction,
): ReadonlySet<string> {
  const plain = (path: string): boolean => {
    if (networkPath(path)) return false;
    try {
      return realPath(resolve(cwd, path)) === resolve(realPath(cwd), path);
    } catch {
      return false;
    }
  };
  return new Set(
    authority.grants
      .filter(
        ({ selector }) =>
          selector.family !== "command" ||
          selector.mode !== "positions" ||
          selector.argv.every(
            (arg, i) =>
              arg.kind !== "workspace-path" || (i < argv.length && plain(argv[i] as string)),
          ),
      )
      .map((grant) => grant.id),
  );
}

/**
 * The remembered grant a command stands on: its own, or, for `sh -c 'a && b'`, a grant for every
 * piece (any other piece asks).
 */
export function rememberedGrant(
  consent: GrantEnforcement,
  authority: AuthoritySnapshot,
  execution: { readonly profileId: string },
  workspaceRoot: string,
  action: CommandAction,
): GrantClaim | undefined {
  const matchOf = (candidate: CommandAction): GrantClaim | undefined => {
    const selector = commandConsentSelectors(candidate, workspaceRoot)[0];
    if (!selector || selector.family !== "command" || selector.mode !== "exact") return undefined;
    return consent.match(
      execution.profileId,
      authority,
      {
        family: "command",
        executable: selector.executable,
        cwd: selector.cwd.path,
        environmentDigest: selector.environmentDigest,
        argv: candidate.argv,
      },
      grantsStayingInFolder(authority, candidate),
    );
  };
  return matchOf(action) ?? chainedGrant(action, workspaceRoot, matchOf);
}

/** Shell words that change the directory or environment later pieces run in, so a chain with one cannot be matched piece by piece. */
const STATE_CHANGING = ["cd", "pushd", "popd", "export", "source", ".", "alias", "set", "unset"];

function chainedGrant(
  action: CommandAction,
  workspaceRoot: string,
  matchOf: (candidate: CommandAction) => GrantClaim | undefined,
): GrantClaim | undefined {
  // Git bash puts its own folders ahead of PATH, so which program a name runs is not known here.
  if (runsWindows()) return undefined;
  const script = commandSplitAnd() ? shellScript(action.executable, action.argv) : undefined;
  const pieces = script === undefined ? undefined : splitAndChain(script);
  const env = { ...passedCommandEnvironment(workspaceRoot), ...action.environment };
  if (pieces?.some(([name]) => name !== undefined && STATE_CHANGING.includes(name)))
    return undefined;
  // The shell also searches relative and empty PATH entries, which lead into the agent's own folder.
  if (env["PATH"]?.split(delimiter).some((entry) => !isAbsolute(entry))) return undefined;
  let first: GrantClaim | undefined;
  for (const [name, ...args] of pieces ?? []) {
    // Without the workspace root: the shell takes the first program on PATH, so that one is matched.
    const executable = name === undefined ? undefined : resolveProgram(name, env);
    const claim =
      executable === undefined ? undefined : matchOf({ ...action, executable, argv: args });
    if (!claim) return undefined;
    first ??= claim;
  }
  return first;
}

/** Programs that start the program named in their arguments; the gates cannot follow all their options. */
const EXEC_WRAPPERS = new Set(
  "stdbuf setsid taskset flock ionice chrt strace ltrace chroot unshare nsenter watch xargs parallel script runuser sg busybox toybox".split(
    " ",
  ),
);
const LOADER = /^ld(?:-linux[-\w.]*)?\.so(?:\.\d+)*$/u;
/** `git -c` keys that cannot make git start a program. Any other key is treated as unreadable. */
const HARMLESS_GIT_CONFIG =
  /^(?:user\.(?:name|email)|color\.[\w.]+|core\.(?:quotepath|autocrlf|safecrlf|filemode|abbrev|precomposeunicode)|advice\.\w+|init\.defaultbranch|commit\.gpgsign|tag\.gpgsign|log\.showsignature|diff\.(?:renames|noprefix|mnemonicprefix)|pull\.(?:rebase|ff)|merge\.(?:ff|conflictstyle)|rebase\.autostash)(?:=|$)/iu;

/** Windows programs that ask for more rights, besides the POSIX ones. */
const WINDOWS_ELEVATION = new Set(["runas", "gsudo"]);
/** Interpreters whose lines the safety checks cannot read. */
const WINDOWS_INTERPRETERS = new Set(["cmd", "powershell", "powershell_ise", "pwsh"]);
/** `runas`, `gsudo`, `sudo` or `-Verb RunAs` as a word anywhere in an interpreter's line. */
const ELEVATION_WORD = /(?:^|[\s;&|({"'`:\\/])(?:runas|gsudo|sudo)(?:\.exe)?(?=$|[\s"'`)};&|])/iu;
/**
 * Programs that start other programs from arguments, or from outside the command's own processes:
 * a person reads these.
 */
const WINDOWS_STARTERS = new Set(
  "wscript cscript mshta schtasks wmic sc forfiles start explorer rundll32 conhost winpty mintty git-bash git-cmd".split(
    " ",
  ),
);

/** The privilege program a piece starts, if it starts one. */
function elevation(piece: readonly string[]): string | undefined {
  const head = piece[0] === UNRECOGNISED_WRAPPER ? piece[1] : piece[0];
  if (head === undefined) return undefined;
  const name = programName(head).toLowerCase();
  if (PRIVILEGE_ELEVATION_EXECUTABLES.has(name)) return name;
  if (!runsWindows()) return undefined;
  if (WINDOWS_ELEVATION.has(name)) return name;
  if (!WINDOWS_INTERPRETERS.has(name)) return undefined;
  const found = ELEVATION_WORD.exec(piece.slice(1).join(" "))?.[0];
  return found === undefined ? undefined : found.replace(/^[^a-z]+/iu, "").toLowerCase();
}

/** A command word Windows runs in a way its words do not show. */
function unreadableOnWindows(head: string): boolean {
  const name = windowsProgramName(head);
  return (
    WINDOWS_INTERPRETERS.has(name) ||
    WINDOWS_STARTERS.has(name) ||
    /\.(?:bat|cmd|ps1|vbs|js)$/u.test(name) ||
    // A short (8.3) name hides which program this is.
    /~\d/u.test(name)
  );
}

/** Whether what `piece` really runs cannot be told from its words. */
function unreadable(piece: readonly string[]): boolean {
  const [head, ...args] = piece;
  if (head === undefined || head === UNRECOGNISED_WRAPPER || head === "[" || head === "[[")
    return false;
  // A program name the shell builds at run time (a variable, a substitution, a glob).
  if (/[$`*?[]/u.test(head.replace(/^\$(?:HOME|\{HOME\})(?=\/)/u, ""))) return true;
  if (runsWindows() && unreadableOnWindows(head)) return true;
  const name = programName(head);
  if (EXEC_WRAPPERS.has(name) || LOADER.test(name)) return true;
  if (name === "find") return args.some((arg) => /^-(?:exec|execdir|ok|okdir)$/u.test(arg));
  if (name !== "git") return false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "-c") {
      if (!HARMLESS_GIT_CONFIG.test(args[++i] ?? "")) return true;
    } else if (arg === "--config-env" || arg.startsWith("--config-env=")) return true;
    else if (["-C", "--git-dir", "--work-tree", "--namespace", "--attr-source"].includes(arg)) i++;
    else if (!arg.startsWith("-")) break;
  }
  return false;
}

/** What the safety rules say about one command and the commands a shell script inside it starts. */
export interface CommandSafety {
  /** A deny pattern or the git guard: refused outright. */
  readonly refusal?: string;
  /** Why the command must always go to a human. */
  readonly critical?: string;
}

export function commandSafety(action: {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
}): CommandSafety {
  const unsandboxed = sandboxRefusal();
  if (unsandboxed !== undefined) return { refusal: unsandboxed };
  const read = commandPieces(action.executable, action.argv);
  // A heredoc that only feeds a file or a message is text: it neither elevates nor hides a program.
  const run = runPieces(action.executable, action.argv);
  if (run.some(([head]) => head !== undefined && startsWsl(head)))
    return {
      refusal: "The command starts WSL, whose processes cannot be ended here. Use Git bash itself.",
    };
  for (const piece of run) {
    const elevated = elevation(piece);
    if (elevated !== undefined)
      return {
        refusal: `The command runs ${elevated}, which asks for more privileges; commands here never do. Run it without ${elevated}, or ask the user to run that step themselves.`,
      };
  }
  // An unreadable piece is listed a second time behind the marker, so a person is asked.
  const hidden = run.filter(unreadable).map((piece) => [UNRECOGNISED_WRAPPER, ...piece]);
  const pieces = hidden.length === 0 ? read : [...read, ...hidden];
  if (isDeniedPath(action.cwd)) return { refusal: `The working directory ${DENIED_PATH_REASON}.` };
  // The person's own rules may name the wrapper or the program behind it.
  const written = rulePieces(action.executable, action.argv);
  const denied = matchedDenyPattern(written, commandSafetySettings.deny);
  if (denied !== undefined)
    return {
      refusal: `The command matches the standing deny pattern "${denied.pattern}".${denied.reason === undefined ? "" : ` ${denied.reason}`}`,
    };
  const refusal = gitGuardRefusal(pieces, action.cwd, commandSafetySettings.gitGuard);
  if (refusal !== undefined) return { refusal };
  const critical = criticalCommandReason(pieces, action.cwd);
  if (critical !== undefined) return { critical };
  const ask = matchedDenyPattern(written, commandSafetySettings.ask);
  return ask === undefined ? {} : { critical: `matches the always-ask pattern "${ask.pattern}"` };
}

/**
 * `commandSafety` remembered per call id: the git guard probes the repository with a process, so a
 * call is judged once and judged again only when asked to (`fresh`, at spawn).
 */
export function safetyByCall(): (
  callId: string,
  action: { readonly executable: string; readonly argv: readonly string[]; readonly cwd: string },
  fresh?: boolean,
) => CommandSafety {
  const calls = new Map<string, CommandSafety>();
  return (callId, action, fresh = false) => {
    const verdict = (!fresh && calls.get(callId)) || commandSafety(action);
    calls.set(callId, verdict);
    return verdict;
  };
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

export function exactDataKeys(
  value: object,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Reflect.ownKeys(value);
  const allowed = new Set([...required, ...optional]);
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    keys.length === required.length + optional.filter((key) => Object.hasOwn(value, key)).length &&
    keys.every((key) => typeof key === "string" && allowed.has(key)) &&
    keys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return (
        descriptor !== undefined && descriptor.enumerable && Object.hasOwn(descriptor, "value")
      );
    })
  );
}

export function text(value: unknown, label: string, maxBytes = 256): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    Buffer.byteLength(value, "utf8") > maxBytes
  ) {
    throw new TypeError(`${label} is invalid`);
  }
  return value;
}

export function relativeWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

export function checkedRelativePath(value: unknown, label: string): string {
  const path = text(value, label, 8 * 1024);
  if (isAbsolute(path) || path.includes("\\") || path.split("/").some((part) => part === "..")) {
    throw new TypeError(`${label} must remain inside the selected workspace`);
  }
  return path;
}

export function captureLimits(value: unknown): NormalizedLimits {
  const defaults = defaultLimits();
  if (value === undefined) return defaults;
  if (
    !isPlainRecord(value) ||
    !exactDataKeys(
      value,
      [],
      ["deadlineMs", "maxStdoutBytes", "maxStderrBytes", "cleanupBudgetMs", "terminationGraceMs"],
    )
  ) {
    throw new TypeError("command limits are invalid");
  }
  const limits = {
    deadlineMs: value["deadlineMs"] ?? defaults.deadlineMs,
    maxStdoutBytes: value["maxStdoutBytes"] ?? defaults.maxStdoutBytes,
    maxStderrBytes: value["maxStderrBytes"] ?? defaults.maxStderrBytes,
    cleanupBudgetMs: value["cleanupBudgetMs"] ?? defaults.cleanupBudgetMs,
    terminationGraceMs: value["terminationGraceMs"] ?? defaults.terminationGraceMs,
  };
  if (
    !Number.isSafeInteger(limits.deadlineMs) ||
    (limits.deadlineMs as number) < 1 ||
    (limits.deadlineMs as number) > 5 * 60_000 ||
    !Number.isSafeInteger(limits.maxStdoutBytes) ||
    (limits.maxStdoutBytes as number) < 0 ||
    (limits.maxStdoutBytes as number) > MAX_CAPTURE_BYTES ||
    !Number.isSafeInteger(limits.maxStderrBytes) ||
    (limits.maxStderrBytes as number) < 0 ||
    (limits.maxStderrBytes as number) > MAX_CAPTURE_BYTES ||
    !Number.isSafeInteger(limits.cleanupBudgetMs) ||
    (limits.cleanupBudgetMs as number) < 0 ||
    (limits.cleanupBudgetMs as number) > (limits.deadlineMs as number) ||
    !Number.isSafeInteger(limits.terminationGraceMs) ||
    (limits.terminationGraceMs as number) < 0 ||
    (limits.terminationGraceMs as number) > (limits.cleanupBudgetMs as number)
  ) {
    throw new TypeError("command limits are outside the supported bounds");
  }
  return Object.freeze(limits as NormalizedLimits);
}

/**
 * The real file an absolute executable path names. Distributions link common programs (merged-usr
 * `/bin` -> `usr/bin`, `/bin/sh` -> `dash`), and the runner only starts canonical files, so a link is
 * followed here and the program it reaches is what gets granted, asked about and run.
 */
export function canonicalExecutable(executable: string): string | { readonly why: string } {
  // Windows has no `/bin/sh`: the name stands for the trusted shell.
  if (runsWindows() && /^\/(?:usr\/)?bin\/(?:ba)?sh$/u.test(executable)) {
    const shell = commandShell();
    return "path" in shell ? shell.path : { why: `needs a shell. ${NO_GIT_BASH.slice(0, -1)}` };
  }
  let resolved: string;
  try {
    // `native` also undoes letter case and short names on Windows.
    resolved = runsWindows() ? realpathSync.native(executable) : realpathSync(executable);
  } catch {
    return { why: `${executable} does not exist` };
  }
  if (!statSync(resolved).isFile()) return { why: `${executable} is not a file` };
  try {
    accessSync(resolved, fsConstants.X_OK);
  } catch {
    return { why: `${executable} is not executable` };
  }
  return resolved;
}

export function captureGrants(value: unknown, workspaceRoot: string): readonly CapturedGrant[] {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > MAX_COMMAND_GRANTS) {
    throw new TypeError("command grants must be a bounded list");
  }
  const ids = new Set<string>();
  const exactTargets = new Set<string>();
  const grants = value.map((entry) => {
    if (
      !isPlainRecord(entry) ||
      !exactDataKeys(entry, ["id", "executable", "directory"], ["requireUserApproval"])
    ) {
      throw new TypeError("command grant has unsupported fields");
    }
    const id = text(entry["id"], "command grant id");
    if (ids.has(id)) throw new TypeError("command grant identities must be unique");
    ids.add(id);
    const executable = text(entry["executable"], "command executable", 8 * 1024);
    if (!isAbsolute(executable)) throw new TypeError("command executable must be absolute");
    const resolved = canonicalExecutable(executable);
    if (typeof resolved !== "string") throw new TypeError(`command executable ${resolved.why}`);
    const directory = checkedRelativePath(entry["directory"], "command grant directory");
    const resolvedDirectory = realPath(resolve(workspaceRoot, directory));
    if (
      !statSync(resolvedDirectory).isDirectory() ||
      !relativeWithin(workspaceRoot, resolvedDirectory)
    ) {
      throw new TypeError("command grant directory must resolve inside the workspace");
    }
    const targetKey = JSON.stringify([resolved, resolvedDirectory]);
    if (exactTargets.has(targetKey)) throw new TypeError("command grant targets must be unique");
    exactTargets.add(targetKey);
    const requireUserApproval = entry["requireUserApproval"] ?? false;
    if (typeof requireUserApproval !== "boolean") {
      throw new TypeError("command grant approval requirement must be boolean");
    }
    return Object.freeze({
      id,
      executable: resolved,
      directory,
      requireUserApproval,
      resolvedDirectory,
    });
  });
  return Object.freeze(grants);
}

export function captureApprovalOptions(value: unknown): RuntimeCommandApprovalOptions {
  if (value === undefined) return Object.freeze({ mode: "always-ask" });
  if (!isPlainRecord(value) || !exactDataKeys(value, [], ["mode", "reviewer", "criteria"])) {
    throw new TypeError("command approval options are invalid");
  }
  const mode = value["mode"] ?? "always-ask";
  if (mode !== "always-ask" && mode !== "auto-approve" && mode !== "approve-all") {
    throw new TypeError("command approval mode is invalid");
  }
  const reviewer =
    value["reviewer"] === undefined
      ? undefined
      : normalizeCommandReviewerSelection(value["reviewer"]);
  const criteria =
    value["criteria"] === undefined ? undefined : normalizeCommandReviewCriteria(value["criteria"]);
  return Object.freeze({
    mode,
    ...(reviewer === undefined ? {} : { reviewer }),
    ...(criteria === undefined ? {} : { criteria }),
  });
}
