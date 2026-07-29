/**
 * sypi-diagnostics/payload — the allowlist. Every field that can leave this
 * machine is constructed here, from a closed set of shapes, and nothing else
 * has a path into a report.
 *
 * The rule is admission, never removal: a value is built from a permitted
 * shape (an enum member, an integer, an identifier matching a fixed pattern, a
 * path segment under a shipped directory) or it is replaced by a constant.
 * There is no filter to forget to update, because there is nothing to filter —
 * free text, absolute paths, prompts, arguments and tool output never reach a
 * builder in the first place.
 */
import { SPEC_SET } from "../../core/index.ts";

export const PAYLOAD_SCHEMA = 1;

/** Stand-in for anything the allowlist did not admit. Carries no information. */
export const OTHER = "<other>";
/** Stand-in for a stack frame outside shipped code. Carries no information. */
export const EXTERNAL = "<external>";

const PLATFORMS = new Set(["aix", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"]);
const ARCHS = new Set(["arm", "arm64", "ia32", "ppc64", "riscv64", "s390x", "x64"]);

const MAX_FRAMES = 8;
const MAX_ERRORS = 16;
const MAX_PATH_SEGMENTS = 3;
const MAX_COUNTER_KEYS = 64;

/**
 * The only directory segment shipped code is recognised by. Deliberately
 * narrower than the tree it matches: `core/` and `extensions/` are ordinary
 * directory names a user's own project is likely to have too, and matching
 * those would admit a path out of somebody's own repository.
 */
const SHIPPED_SEGMENT = /^sypi-[a-z0-9-]+$/u;
/** An error class name: an identifier, never a sentence. */
const CLASS_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u;
/** A capture-site code: a static identifier authored in this repository. */
const SITE_CODE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+){0,4}$/u;
/** A slash-command name as typed. */
const COMMAND_INPUT = /^\/([A-Za-z0-9][A-Za-z0-9:._-]{0,63})(?:\s|$)/u;

export interface DiagnosticsError {
  /** Error class name, or `Error` when the class name is not identifier-shaped. */
  readonly name: string;
  /** The capture site, a constant authored here — never derived from anything at runtime. */
  readonly code: string;
  readonly frames: readonly string[];
  readonly count: number;
}

export interface DiagnosticsPayload {
  readonly schema: number;
  readonly spec: string;
  readonly release: string;
  readonly platform: string;
  readonly arch: string;
  readonly node: number;
  readonly commands: Readonly<Record<string, number>>;
  readonly toolErrors: Readonly<Record<string, number>>;
  readonly providerStatus: Readonly<Record<string, number>>;
  readonly errors: readonly DiagnosticsError[];
}

export interface PayloadCounts {
  readonly commands: ReadonlyMap<string, number>;
  readonly toolErrors: ReadonlyMap<string, number>;
  readonly providerStatus: ReadonlyMap<string, number>;
  readonly errors: readonly DiagnosticsError[];
}

/**
 * A file path reduced to its shipped-code tail, or `undefined` when no shipped
 * segment appears in it. Emission starts at the first shipped segment, so no
 * directory above it — a home directory, a repository name, a customer's
 * project — can be part of the result whatever the install layout is.
 */
export function shippedPath(file: string): string | undefined {
  const segments = file.split(/[\\/]/u).filter((segment) => segment !== "");
  const start = segments.findIndex((segment) => SHIPPED_SEGMENT.test(segment));
  if (start < 0) return undefined;
  const tail = segments.slice(start, start + MAX_PATH_SEGMENTS);
  return tail.length === 0 ? undefined : tail.join("/");
}

const FRAME_PAREN = /\(([^()]+):(\d+):\d+\)\s*$/u;
const FRAME_BARE = /\bat\s+([^\s()]+):(\d+):\d+\s*$/u;

function frameOf(line: string): string {
  const match = FRAME_PAREN.exec(line) ?? FRAME_BARE.exec(line);
  const rawFile = match?.[1];
  const rawLine = match?.[2];
  if (rawFile === undefined || rawLine === undefined) return EXTERNAL;
  const file = rawFile.startsWith("file://") ? rawFile.slice("file://".length) : rawFile;
  const shipped = shippedPath(file);
  return shipped === undefined ? EXTERNAL : `${shipped}:${rawLine}`;
}

/** Stack frames reduced to shipped-code locations; everything else collapses to a constant. */
export function admitFrames(stack: unknown): readonly string[] {
  if (typeof stack !== "string") return [];
  const frames: string[] = [];
  for (const line of stack.split("\n")) {
    if (!/^\s*at\s/u.test(line)) continue; // the message line, which never leaves
    frames.push(frameOf(line));
    if (frames.length >= MAX_FRAMES) break;
  }
  return frames;
}

export function errorName(error: unknown): string {
  const name = error instanceof Error ? error.constructor.name : "";
  return CLASS_NAME.test(name) ? name : "Error";
}

/** A capture-site code, or `undefined` when it is not the static shape a call site may pass. */
export function admitCode(code: string): string | undefined {
  return SITE_CODE.test(code) ? code : undefined;
}

/**
 * The command name a line of input invoked, or `undefined` when it invoked
 * none. Only the name is ever returned; arguments are not parsed, not
 * returned, and not retained.
 */
export function commandFromInput(text: string): string | undefined {
  return COMMAND_INPUT.exec(text)?.[1];
}

/**
 * A command name is admitted only when the file that registered it sits under
 * a shipped directory. A user's own prompt template or skill lives in their
 * own directories, so its name — which they chose, and which can say anything —
 * is counted as {@link OTHER} instead.
 */
export function admitCommandName(name: string, sourcePath: string | undefined): string {
  if (sourcePath === undefined || shippedPath(sourcePath) === undefined) return OTHER;
  return COMMAND_INPUT.test(`/${name} `) ? name : OTHER;
}

/** A tool name is admitted only when it is one this build registered. */
export function admitToolName(name: string, registered: ReadonlySet<string>): string {
  return registered.has(name) && CLASS_NAME.test(name.replace(/[.-]/gu, "_")) ? name : OTHER;
}

/** An HTTP status, as its own string, or `undefined` when it is not one. */
export function admitStatus(status: unknown): string | undefined {
  if (typeof status !== "number" || !Number.isInteger(status)) return undefined;
  return status >= 100 && status <= 599 ? String(status) : undefined;
}

function enumOr(value: string, allowed: ReadonlySet<string>): string {
  return allowed.has(value) ? value : OTHER;
}

function nodeMajor(version: string): number {
  const major = Number.parseInt(version.replace(/^v/u, ""), 10);
  return Number.isInteger(major) && major > 0 && major < 1000 ? major : 0;
}

function countsOf(counts: ReadonlyMap<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  let keys = 0;
  for (const [key, value] of counts) {
    if (!Number.isInteger(value) || value <= 0) continue;
    if (keys >= MAX_COUNTER_KEYS) {
      out[OTHER] = (out[OTHER] ?? 0) + value;
      continue;
    }
    out[key] = value;
    keys += 1;
  }
  return out;
}

export interface Machine {
  readonly platform: string;
  readonly arch: string;
  readonly nodeVersion: string;
  readonly release: string;
}

const RELEASE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?$/u;

/** The whole report, built field by field from admitted values only. */
export function buildPayload(counts: PayloadCounts, machine: Machine): DiagnosticsPayload {
  return {
    schema: PAYLOAD_SCHEMA,
    spec: SPEC_SET,
    release: RELEASE.test(machine.release) ? machine.release : OTHER,
    platform: enumOr(machine.platform, PLATFORMS),
    arch: enumOr(machine.arch, ARCHS),
    node: nodeMajor(machine.nodeVersion),
    commands: countsOf(counts.commands),
    toolErrors: countsOf(counts.toolErrors),
    providerStatus: countsOf(counts.providerStatus),
    errors: counts.errors.slice(0, MAX_ERRORS),
  };
}

/** Is there anything worth a request? An empty report is never sent. */
export function isEmptyPayload(payload: DiagnosticsPayload): boolean {
  return (
    Object.keys(payload.commands).length === 0 &&
    Object.keys(payload.toolErrors).length === 0 &&
    Object.keys(payload.providerStatus).length === 0 &&
    payload.errors.length === 0
  );
}
