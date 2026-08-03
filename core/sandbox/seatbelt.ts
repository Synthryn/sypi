/**
 * sypi-core/sandbox/seatbelt — builds a macOS seatbelt profile and wraps a bash
 * command so the kernel enforces it: allow-by-default, deny file writes, then
 * re-allow under cwd + temp + trusted roots. Wrapped as `sandbox-exec -p
 * '<profile>' /bin/sh -c '<command>'` so the command's own redirections run
 * inside the sandbox, not the unsandboxed outer shell.
 */
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Per-process signature stamped into every generated profile, marking a
 * command as ours (not just "starts with sandbox-exec"). The random suffix is
 * unforgeable by the model — SyPi never reflects the wrapped command back to it
 * — so a forged sandbox-exec lacks the signature, is NOT mistaken for already
 * wrapped, and gets nested inside our deny-default outer, which can only
 * further restrict, never widen.
 */
const SEATBELT_SIGNATURE = `sypi-seatbelt-v1-${randomBytes(8).toString("hex")}`;

export function isSandboxWrapped(command: string): boolean {
  return command.includes(SEATBELT_SIGNATURE);
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function seatbeltLiteral(path: string): string {
  return `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Canonical absolute form for seatbelt subpath matching — macOS temp paths are
 * symlinks (`/tmp` -> `/private/tmp`) and seatbelt matches the real path. */
export function canonicalRoot(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

/** Device nodes commands routinely write to — always write-allowed regardless of roots. */
const ALWAYS_WRITABLE_DEVICES = [
  "/dev/null",
  "/dev/zero",
  "/dev/dtracehelper",
  "/dev/tty",
  "/dev/stdin",
  "/dev/stdout",
  "/dev/stderr",
];

/** Allow-by-default, deny all writes, then re-allow `writeRoots` + devices —
 * seatbelt's last-match-wins carves the roots back out of the deny. */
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

/** Write roots for `cwd`: itself, OS temp dirs (build tools/git write there
 * constantly), and trusted folders. */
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

export function wrapCommandWithRoots(command: string, writeRoots: readonly string[]): string {
  const profile = buildSeatbeltProfile(writeRoots);
  return `sandbox-exec -p ${shellSingleQuote(profile)} /bin/sh -c ${shellSingleQuote(command)}`;
}

export function wrapWithSandbox(
  command: string,
  cwd: string,
  trustedFolders: readonly string[],
): string {
  return wrapCommandWithRoots(command, defaultWriteRoots(cwd, trustedFolders));
}
