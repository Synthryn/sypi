/**
 * jardopi-sandbox/seatbelt — build a macOS seatbelt profile and wrap a bash
 * command so the kernel enforces it (`enforce` mode). Pure string helpers, no
 * side effects — the caller mutates the tool-call command with `wrapWithSandbox`.
 *
 * The policy is "workspace-write": everything is allowed EXCEPT file writes,
 * which are denied by default and re-allowed only under an explicit set of
 * roots (the working directory, the OS temp dirs, and any trusted folders).
 * Reads, process exec, and network all pass, so ordinary commands keep working
 * while writes outside the boundary are stopped by the kernel. A seatbelt
 * profile is inherited by child processes automatically, so wrapping the top
 * shell covers the whole process tree for free.
 *
 * The wrapped form is `sandbox-exec -p '<profile>' /bin/sh -c '<command>'`: the
 * original command is re-entered through a shell INSIDE the sandbox so its own
 * redirections (`> file`) are subject to the policy too, not run by the outer
 * shell where they would escape it.
 */
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Per-process signature stamped into every profile we generate, so a wrapped
 * command is recognizable as OURS — not merely "starts with sandbox-exec". The
 * version tag aids debugging; the random suffix makes it unforgeable by the
 * model: Pi executes the mutated (wrapped) command without reflecting it back to
 * the model, so the model never sees this nonce and cannot embed it to smuggle a
 * permissive `sandbox-exec -p '(allow default)'` past the idempotency skip.
 * A forged sandbox-exec lacks the signature, so it is NOT treated as wrapped and
 * gets nested inside our deny-default outer — which macOS can only further
 * restrict, never widen.
 */
const SEATBELT_SIGNATURE = `jardopi-seatbelt-v1-${randomBytes(8).toString("hex")}`;

/**
 * True only when `command` was wrapped by THIS process — it carries our unique
 * signature. Deliberately not a bare `sandbox-exec` match: that would let a
 * model-forged `sandbox-exec -p '(allow default)' ...` be mistaken for an
 * already-sandboxed command and skipped, running under the model's own
 * permissive profile (permissions is no backstop — its normalizer does not
 * unwrap sandbox-exec). Requiring our signature means a forged wrapper is not
 * recognized, so enforce mode nests it inside our deny-default outer.
 */
export function isSandboxWrapped(command: string): boolean {
  return command.includes(SEATBELT_SIGNATURE);
}

/** Single-quote a string for POSIX sh, escaping any embedded single quotes. */
export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** A path as a double-quoted seatbelt string literal (escapes `\` and `"`). */
function seatbeltLiteral(path: string): string {
  return `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Canonical absolute form of a root for seatbelt subpath matching. macOS temp
 * paths are symlinks (`/tmp` -> `/private/tmp`, `/var/folders` under `/private`)
 * and seatbelt matches the REAL path, so resolve symlinks when the path exists;
 * fall back to a plain resolve for a not-yet-created trusted folder.
 */
export function canonicalRoot(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * The device nodes commands routinely write to (stdout/stderr redirection, tty,
 * /dev/null). Denying these would break almost everything, so they are always
 * write-allowed regardless of the roots.
 */
const ALWAYS_WRITABLE_DEVICES = [
  "/dev/null",
  "/dev/zero",
  "/dev/dtracehelper",
  "/dev/tty",
  "/dev/stdin",
  "/dev/stdout",
  "/dev/stderr",
];

/**
 * Build the seatbelt profile: allow-by-default, deny all file writes, then
 * re-allow writes only under `writeRoots` (already canonicalized) and the device
 * nodes. Last match wins in seatbelt, so the trailing allows carve the roots back
 * out of the blanket write-deny. The first line is our signature as an SBPL
 * comment (`;` runs to end of line, so the profile is newline-joined — passed as
 * one `-p` argument, seatbelt parses the multi-line string fine).
 */
export function buildSeatbeltProfile(writeRoots: readonly string[]): string {
  const rootAllows = writeRoots.map((root) => `(subpath ${seatbeltLiteral(root)})`);
  const deviceAllows = ALWAYS_WRITABLE_DEVICES.map((dev) => `(literal ${seatbeltLiteral(dev)})`);
  const writeAllow =
    rootAllows.length + deviceAllows.length > 0
      ? `(allow file-write* ${[...rootAllows, ...deviceAllows].join(" ")})`
      : "";
  return [
    `; ${SEATBELT_SIGNATURE}`,
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    writeAllow,
  ]
    .filter((clause) => clause !== "")
    .join("\n");
}

/**
 * The write roots for a working directory: the (canonicalized) cwd, the OS temp
 * dirs, and any trusted folders. Temp dirs are included because build tools,
 * git, and package managers write there constantly; excluding them would make
 * `enforce` mode break ordinary work rather than contain it.
 */
export function defaultWriteRoots(cwd: string, trustedFolders: readonly string[]): string[] {
  const tmp = process.env["TMPDIR"];
  const roots = [
    cwd,
    ...(tmp !== undefined && tmp !== "" ? [tmp] : []),
    "/tmp",
    "/private/tmp",
    "/private/var/folders",
    ...trustedFolders,
  ];
  const canonical = roots.map(canonicalRoot);
  return [...new Set(canonical)];
}

/** Wrap a command to run under seatbelt with an explicit set of write roots. */
export function wrapCommandWithRoots(command: string, writeRoots: readonly string[]): string {
  const profile = buildSeatbeltProfile(writeRoots);
  return `sandbox-exec -p ${shellSingleQuote(profile)} /bin/sh -c ${shellSingleQuote(command)}`;
}

/**
 * Wrap a bash command so out-of-boundary file writes are denied by the kernel.
 * The boundary is cwd + the OS temp dirs + `trustedFolders`.
 */
export function wrapWithSandbox(
  command: string,
  cwd: string,
  trustedFolders: readonly string[],
): string {
  return wrapCommandWithRoots(command, defaultWriteRoots(cwd, trustedFolders));
}
