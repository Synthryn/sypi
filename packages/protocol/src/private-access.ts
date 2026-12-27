/**
 * Whether a file, folder or socket is private to the current user. Everything here that depends on
 * the platform stays here. POSIX is asked for the owner and mode bits. Windows has neither, so the
 * access list of the folder is read instead and what is inside relies on inheriting it.
 */
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync } from "node:fs";
import { dirname, win32 } from "node:path";

/** The operating system as this module sees it; tests put their own in its place. */
export interface AccessSystem {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  run(
    program: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv,
  ): {
    readonly status: number | null;
    readonly stdout: string;
    readonly error?: Error | undefined;
  };
}

const host = (): AccessSystem => ({
  platform: process.platform,
  env: process.env,
  run: (program, args, env) =>
    spawnSync(program, args, { env, encoding: "utf8", timeout: 30_000, windowsHide: true }),
});

const unverifiable = (why: string): Error =>
  new Error(`SyPi cannot check on this system that its files are private to you: ${why}`);

/** The current user's id; throws where ownership cannot be checked. */
function userId(): number {
  if (process.getuid === undefined) throw unverifiable("it has no user ids");
  return process.getuid();
}

/** Throws at once on a POSIX system without user ids; Windows is checked with the first folder. */
export function requireAccessChecks(system: AccessSystem = host()): void {
  if (system.platform !== "win32") userId();
}

export type AccessProblem = "another-user" | "open-to-others" | "owner-lacks-access";

/** How a refusal names what is required. */
export function accessRule(mode: string, system: AccessSystem = host()): string {
  return system.platform === "win32"
    ? "an access list naming only you, SYSTEM and Administrators"
    : `mode ${mode}`;
}

/** Variables Windows PowerShell needs; nothing else of this process reaches it. */
const POWERSHELL_ENVIRONMENT = [
  "SystemRoot",
  "windir",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "LOCALAPPDATA",
];

/**
 * Runs a constant script in the Windows PowerShell that comes with Windows. Anything that varies
 * goes in `variables`, never into the script text.
 */
export function runWindowsPowerShell(
  script: string,
  variables: Readonly<Record<string, string>>,
  system: AccessSystem = host(),
): string {
  const root = system.env["SystemRoot"];
  if (root === undefined || !win32.isAbsolute(root))
    throw unverifiable("the Windows folder is unknown (SystemRoot)");
  const program = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env: NodeJS.ProcessEnv = {};
  for (const name of POWERSHELL_ENVIRONMENT) {
    if (system.env[name] !== undefined) env[name] = system.env[name];
  }
  const encoded = Buffer.from(
    `$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n${script}`,
    "utf16le",
  ).toString("base64");
  const result = system.run(
    program,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    { ...env, ...variables },
  );
  if (result.error !== undefined || result.status !== 0)
    throw unverifiable(
      `${program} ${result.error ? `could not be run (${result.error.message})` : `failed (exit ${result.status ?? "signal"})`}`,
    );
  return result.stdout;
}

const SYSTEM_SID = "S-1-5-18";
const ADMINISTRATORS_SID = "S-1-5-32-544";

/**
 * Prints the folder's owner and access rules by SID, so a localized Windows reads the same. With
 * SYPI_CREATE_FOLDER the folder is first created already carrying an owner-only, uninherited list:
 * there is no moment at which it has its parent's.
 */
const ACCESS_SCRIPT = `
$path = $env:SYPI_PRIVATE_FOLDER
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$sidType = [System.Security.Principal.SecurityIdentifier]
if ($env:SYPI_CREATE_FOLDER -eq '1') {
  $new = [System.Security.AccessControl.DirectorySecurity]::new()
  $new.SetAccessRuleProtection($true, $false)
  foreach ($sid in @($me.Value, '${SYSTEM_SID}', '${ADMINISTRATORS_SID}')) {
    $new.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
      [System.Security.Principal.SecurityIdentifier]::new($sid),
      'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
  }
  [void][System.IO.Directory]::CreateDirectory($path, $new)
}
$acl = [System.IO.Directory]::GetAccessControl($path)
"me $($me.Value)"
"owner $($acl.GetOwner($sidType).Value)"
foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
  "$($rule.AccessControlType.ToString().ToLowerInvariant()) $($rule.IdentityReference.Value)"
}
'end'
`;

/** The first reason the listed owner and rules are not private; throws on any other output. */
function judgeAccessList(output: string, folder: string): AccessProblem | undefined {
  const unreadable = () => unverifiable(`the access list of ${folder} could not be read`);
  const lines = output.trim().split(/\r?\n/u);
  if (lines.pop() !== "end") throw unreadable();
  const listed = new Map<string, string[]>(
    ["me", "owner", "allow", "deny"].map((kind) => [kind, []]),
  );
  for (const line of lines) {
    const [, kind = "", sid = ""] = /^(\w+) (S-1(?:-\d+)+)$/u.exec(line) ?? [];
    const sids = listed.get(kind);
    if (!sids) throw unreadable();
    sids.push(sid);
  }
  const [me, ...otherMe] = listed.get("me") ?? [];
  const [owner, ...otherOwners] = listed.get("owner") ?? [];
  const allowed = listed.get("allow") ?? [];
  // No allow rule at all is also how a missing list, which lets everyone in, can read.
  if (!me || !owner || otherMe.length > 0 || otherOwners.length > 0 || allowed.length === 0)
    throw unreadable();
  const trusted = new Set([me, SYSTEM_SID, ADMINISTRATORS_SID]);
  if (!trusted.has(owner)) return "another-user";
  if (allowed.some((sid) => !trusted.has(sid))) return "open-to-others";
  return allowed.includes(me) ? undefined : "owner-lacks-access";
}

function readAccessList(
  folder: string,
  system: AccessSystem,
  create: boolean,
): AccessProblem | undefined {
  const output = runWindowsPowerShell(
    ACCESS_SCRIPT,
    { SYPI_PRIVATE_FOLDER: folder, ...(create ? { SYPI_CREATE_FOLDER: "1" } : {}) },
    system,
  );
  return judgeAccessList(output, folder);
}

/** Folders found private in this process, with which folder each name then meant. */
const verified = new Map<string, string>();

/** Which folder a path names now; undefined for a missing one, a file, a link or a junction. */
function folderIdentity(path: string): string | undefined {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat?.isDirectory() ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : undefined;
}

/**
 * Whether the folder is, or is reached through real folders only from, one already found private.
 * A link or junction on the way ends the search, and a folder put in another's place has another
 * identity; both are then read for themselves.
 */
function covered(folder: string): boolean {
  for (let current = folder; ; current = dirname(current)) {
    const identity = folderIdentity(current);
    if (identity === undefined) return false;
    if (verified.get(current) === identity) return true;
    if (dirname(current) === current) return false;
  }
}

/**
 * One PowerShell run for the first folder asked about, none for what it contains: those inherit its
 * list. Only an account the list admits could give something inside another one.
 */
function folderProblem(folder: string, system: AccessSystem): AccessProblem | undefined {
  if (covered(folder)) return undefined;
  const identity = folderIdentity(folder);
  if (identity === undefined) throw unverifiable(`${folder} is not a real folder`);
  const problem = readAccessList(folder, system, false);
  if (problem === undefined) verified.set(folder, identity);
  return problem;
}

const othersHaveAccess = (mode: number): boolean => (mode & 0o077) !== 0;

/**
 * The first reason the entry at `path`, described by `stat`, is not private, or undefined.
 * `ownerBits` are the mode bits the owner must have. Links and file types are the caller's to check,
 * on a stat that did not follow them.
 */
export function accessProblem(
  path: string,
  stat: { readonly uid: number; readonly mode: number; isDirectory(): boolean },
  ownerBits = 0,
  system: AccessSystem = host(),
): AccessProblem | undefined {
  if (system.platform === "win32")
    return folderProblem(stat.isDirectory() ? path : dirname(path), system);
  if (stat.uid !== userId()) return "another-user";
  if (othersHaveAccess(stat.mode)) return "open-to-others";
  if ((stat.mode & ownerBits) !== ownerBits) return "owner-lacks-access";
  return undefined;
}

/** A link that opening would follow: Windows has no O_NOFOLLOW to refuse it with. */
export function isUnrefusedLink(path: string, system: AccessSystem = host()): boolean {
  return (
    system.platform === "win32" &&
    (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false)
  );
}

/**
 * Creates a folder, with any missing parents, that only this user can use. An existing one is left
 * as it is: whether it is private is what `accessProblem` answers.
 */
export function makePrivateDirectory(path: string, system: AccessSystem = host()): void {
  if (system.platform !== "win32") {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    return;
  }
  if (lstatSync(path, { throwIfNoEntry: false })) return;
  if (covered(dirname(path))) {
    mkdirSync(path);
    return;
  }
  if (readAccessList(path, system, true) !== undefined)
    throw unverifiable(`${path} could not be made private to you`);
  const identity = folderIdentity(path);
  if (identity !== undefined) verified.set(path, identity);
}
