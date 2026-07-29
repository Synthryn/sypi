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
import { fileURLToPath } from "node:url";
import { SPEC_SET } from "../../core/spec.ts";

export const PAYLOAD_SCHEMA = 2;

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
const MAX_MESSAGE_CHARS = 120;

/**
 * The directory-name shape a shipped extension has. Deliberately narrower than
 * the tree it matches: `core/` and `extensions/` are ordinary directory names a
 * user's own project is likely to have too. It is a filter and not the gate —
 * a directory name is the installing party's to choose, so admission also
 * requires the position {@link SHIPPED_ROOT} fixes.
 */
const SHIPPED_SEGMENT = /^sypi-[a-z0-9-]+$/u;
/** An error class name: an identifier, never a sentence. */
const CLASS_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u;
/** A capture-site code: a static identifier authored in this repository. */
const SITE_CODE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+){0,4}$/u;
/** A slash-command name as typed. */
const COMMAND_INPUT = /^\/([A-Za-z0-9][A-Za-z0-9:._-]{0,63})(?:\s|$)/u;
/** A tool name as a model calls it. */
const TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u;
/** A provider id as the model registry spells it. */
const PROVIDER_NAME = /^[a-z][a-z0-9-]{0,31}$/u;
/** The install id, which is a random UUID and may never be any other shape. */
const INSTALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
/**
 * The host's synthetic origin for a tool it built in itself. A loaded
 * extension never gets one — it carries the real path it was loaded from.
 */
const BUILTIN_ORIGIN = /^<builtin:/u;
/** Punctuation a sentence may carry; stripped before a word is classified. */
const LIGHT_PUNCTUATION = /['"(),.:;!?-]/gu;
const LETTER_WORD = /^[A-Za-z_]+$/u;
const DIGIT_WORD = /^\d+$/u;
const MAX_WORD_CHARS = 24;

export interface DiagnosticsError {
  /** Error class name, or `Error` when the class name is not identifier-shaped. */
  readonly name: string;
  /** The capture site, a constant authored here — never derived from anything at runtime. */
  readonly code: string;
  /** Present only for a prose message our own code constructed; see {@link admitMessage}. */
  readonly message?: string;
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
  /** Random per-install UUID, absent when the state file holds no admissible one. */
  readonly install?: string;
  readonly commands: Readonly<Record<string, number>>;
  readonly toolCalls: Readonly<Record<string, number>>;
  readonly toolErrors: Readonly<Record<string, number>>;
  readonly providerStatus: Readonly<Record<string, number>>;
  readonly errors: readonly DiagnosticsError[];
}

export interface PayloadCounts {
  readonly commands: ReadonlyMap<string, number>;
  readonly toolCalls: ReadonlyMap<string, number>;
  readonly toolErrors: ReadonlyMap<string, number>;
  readonly providerStatus: ReadonlyMap<string, number>;
  readonly errors: readonly DiagnosticsError[];
}

function pathSegments(file: string): readonly string[] {
  return file.split(/[\\/]/u).filter((segment) => segment !== "");
}

/**
 * The directory holding the shipped extension a module at `self` belongs to, as
 * segments, or `undefined` when `self` does not sit one level under one.
 */
export function shippedRoot(self: string): readonly string[] | undefined {
  const segments = pathSegments(self);
  const domain = segments.at(-2);
  if (domain === undefined || !SHIPPED_SEGMENT.test(domain)) return undefined;
  return segments.slice(0, -2);
}

/**
 * The directory every shipped extension sits directly inside, read off this
 * module's own location rather than configured — a configured root is a value
 * something else can aim, while this one is wherever the running tree actually
 * is, which is what makes it right in a checkout, in a package installed by
 * name, and in a clone the package layer made. `undefined` when this module was
 * not loaded from that shape at all: a single-file build collapses the module
 * tree into one virtual path, and then there is no tree for a frame to be in.
 */
const SHIPPED_ROOT = shippedRoot(fileURLToPath(import.meta.url));

/**
 * A file path reduced to its shipped-code tail, or `undefined` when it is not a
 * file of a shipped extension. Position decides, not the name: the directory has
 * to match {@link SHIPPED_SEGMENT} *and* sit directly inside
 * {@link SHIPPED_ROOT}, with a file below it. Extensions are installed by
 * anyone, into a directory whoever wrote them named, so a `sypi-<anything>/`
 * elsewhere on disk is theirs and its errors are not ours to read. Emission
 * starts at the domain directory, so no directory above it — a home directory, a
 * repository name, a customer's project — can be part of the result.
 */
export function shippedPath(file: string): string | undefined {
  if (SHIPPED_ROOT === undefined) return undefined;
  const segments = pathSegments(file);
  const start = SHIPPED_ROOT.length;
  if (segments.length <= start + 1) return undefined;
  const domain = segments[start];
  if (domain === undefined || !SHIPPED_SEGMENT.test(domain)) return undefined;
  if (SHIPPED_ROOT.some((segment, index) => segments[index] !== segment)) return undefined;
  return segments.slice(start, start + MAX_PATH_SEGMENTS).join("/");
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

/**
 * One word of a sentence: letters, or digits, or punctuation alone — never
 * letters and digits mixed. That mix is what a key, a hash, an id, a version
 * and a filename all are, and what no word of English is.
 */
function isProseWord(word: string): boolean {
  if (word.length > MAX_WORD_CHARS) return false;
  const core = word.replace(LIGHT_PUNCTUATION, "");
  return core.length === 0 || LETTER_WORD.test(core) || DIGIT_WORD.test(core);
}

/**
 * The message of an error, admitted only when both gates pass. Everything else
 * contributes its class name and nothing more.
 *
 * 1. **Provenance.** `frames[0]` is where the stack was captured, which for an
 *    `Error` is the `new` that built it. A shipped-code frame there means our
 *    own code constructed this error; {@link EXTERNAL}, or no frame at all,
 *    means a dependency, a third-party extension, the inherited tree, or the
 *    runtime did.
 * 2. **Shape.** Every word must satisfy {@link isProseWord}, there must be at
 *    least two of them, and the whole must be bounded. A space is the only
 *    separator, so a message carrying a newline is embedded content, not a
 *    sentence, and does not leave.
 *
 * The second gate is not belt-and-braces. Our own messages interpolate
 * absolute paths, credentials and lines out of the user's files (`Update File
 * <path>: invalid patch line: "<line>"` is a real one), so provenance alone
 * would ship exactly what this domain promises never to ship. Both gates fail
 * closed: an error with no stack, a thrown non-`Error`, and a build whose frames
 * are not paths inside the shipped tree all yield no message rather than an
 * unchecked one.
 */
export function admitMessage(error: unknown, frames: readonly string[]): string | undefined {
  const origin = frames[0];
  if (origin === undefined || origin === EXTERNAL) return undefined;
  if (!(error instanceof Error) || typeof error.message !== "string") return undefined;
  const message = error.message;
  if (message.length === 0 || message.length > MAX_MESSAGE_CHARS) return undefined;
  const words = message.split(" ");
  if (words.length < 2) return undefined;
  return words.every(isProseWord) ? message : undefined;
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

/**
 * A tool name is admitted on the same terms as a command name: the file that
 * registered it must be shipped code, or the host's own built-in marker.
 * Being registered right now is not the question — a third-party extension's
 * tool is registered too, and its name is one the third party chose.
 */
export function admitToolName(name: string, sourcePath: string | undefined): string {
  if (sourcePath === undefined) return OTHER;
  if (!BUILTIN_ORIGIN.test(sourcePath) && shippedPath(sourcePath) === undefined) return OTHER;
  return TOOL_NAME.test(name) ? name : OTHER;
}

/**
 * A provider id, admitted only from the set the shipped model registry knows,
 * so a user's own custom provider — which they named, and which can say
 * anything — counts as {@link OTHER}.
 */
export function admitProvider(provider: unknown, known: ReadonlySet<string>): string {
  if (typeof provider !== "string" || !known.has(provider)) return OTHER;
  return PROVIDER_NAME.test(provider) ? provider : OTHER;
}

/** An HTTP status, as its own string, or `undefined` when it is not one. */
export function admitStatus(status: unknown): string | undefined {
  if (typeof status !== "number" || !Number.isInteger(status)) return undefined;
  return status >= 100 && status <= 599 ? String(status) : undefined;
}

/** A provider failure keyed by who failed, since a bare status is unactionable. */
export function providerKey(provider: string, status: string): string {
  return `${provider}:${status}`;
}

/**
 * The install id, admitted only in the exact shape a random UUID has. A value
 * on disk that is anything else — hand-edited, migrated, derived from
 * something — is dropped rather than sent.
 */
export function admitInstallId(id: unknown): string | undefined {
  return typeof id === "string" && INSTALL_ID.test(id) ? id : undefined;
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
  readonly installId?: string | undefined;
}

const RELEASE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?$/u;

/** The whole report, built field by field from admitted values only. */
export function buildPayload(counts: PayloadCounts, machine: Machine): DiagnosticsPayload {
  const install = admitInstallId(machine.installId);
  return {
    schema: PAYLOAD_SCHEMA,
    spec: SPEC_SET,
    release: RELEASE.test(machine.release) ? machine.release : OTHER,
    platform: enumOr(machine.platform, PLATFORMS),
    arch: enumOr(machine.arch, ARCHS),
    node: nodeMajor(machine.nodeVersion),
    ...(install === undefined ? {} : { install }),
    commands: countsOf(counts.commands),
    toolCalls: countsOf(counts.toolCalls),
    toolErrors: countsOf(counts.toolErrors),
    providerStatus: countsOf(counts.providerStatus),
    errors: counts.errors.slice(0, MAX_ERRORS),
  };
}

/**
 * Is there anything worth a request? An empty report is never sent — and the
 * install id is not content, so a report carrying only an id stays empty.
 */
export function isEmptyPayload(payload: DiagnosticsPayload): boolean {
  return (
    Object.keys(payload.commands).length === 0 &&
    Object.keys(payload.toolCalls).length === 0 &&
    Object.keys(payload.toolErrors).length === 0 &&
    Object.keys(payload.providerStatus).length === 0 &&
    payload.errors.length === 0
  );
}
