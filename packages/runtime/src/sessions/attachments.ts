import { execFile } from "node:child_process";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { insideSypiState } from "../context/added-root-policy.ts";
import { fileBlock, harBlock } from "./user-context.ts";
import { GitRefused, safeGit } from "../commands/safe-git.ts";

/** A file the user mentioned: a workspace path and optional 1-based inclusive line range. */
export interface AttachmentRef {
  readonly path: string;
  readonly from?: number;
  readonly to?: number;
}

export type AttachmentResult =
  | { readonly ok: true; readonly blocks: readonly string[] }
  | { readonly ok: false; readonly reason: string };

const MAX_ATTACHMENTS = 16;
/** Bytes of one file that reach the model. */
export const MAX_ATTACHMENT_BYTES = 64 * 1024;
/** Bytes of all files of one prompt. */
export const MAX_ATTACHED_BYTES = 256 * 1024;
/** A line range is cut from at most this much of the file. */
const MAX_RANGE_SOURCE_BYTES = 4 * 1024 * 1024;
const MAX_PATH_LENGTH = 4096;
/** A HAR capture is read whole to be queried; it never reaches the model as raw text. */
const MAX_HAR_BYTES = 64 * 1024 * 1024;

/** Keeps a HAR capture for the `har` tool: its entry count, or why it is not a usable capture. */
type HarAttacher = (path: string, text: string) => { readonly entries: number } | string;

const git = promisify(execFile);

const isLine = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

/** The wire value as references, or `undefined` when it is not a well-formed list. */
export function parseAttachmentRefs(value: unknown): AttachmentRef[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS) return undefined;
  const refs: AttachmentRef[] = [];
  for (const item of value) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return undefined;
    const { path, from, to, ...extra } = item as Record<string, unknown>;
    if (
      Object.keys(extra).length > 0 ||
      typeof path !== "string" ||
      path === "" ||
      path.length > MAX_PATH_LENGTH ||
      path.includes("\0") ||
      (from !== undefined && !isLine(from)) ||
      (to !== undefined && (from === undefined || !isLine(to) || to < from))
    )
      return undefined;
    refs.push({
      path,
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
    });
  }
  return refs;
}

/** Why git keeps `relativePath` out, when the workspace is a repository that ignores it. */
async function gitIgnored(root: string, relativePath: string): Promise<string | undefined> {
  try {
    const safe = await safeGit(root, ["check-ignore", "-q", "--", relativePath]);
    await git("git", safe.args, { cwd: root, env: safe.env });
    return "ignored by the workspace's ignore rules";
  } catch (error) {
    if (error instanceof GitRefused) return error.message;
    // Exit 1 means not ignored; any other failure (not a repository, no git) means no ignore rules.
    return undefined;
  }
}

async function readHead(path: string, limit: number): Promise<{ buffer: Buffer; more: boolean }> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(buffer, 0, limit + 1, 0);
    return { buffer: buffer.subarray(0, Math.min(bytesRead, limit)), more: bytesRead > limit };
  } finally {
    await handle.close();
  }
}

/** Longest prefix of `text` within `bytes` UTF-8 bytes, cut on a character boundary. */
function clipBytes(text: string, bytes: number): { text: string; clipped: boolean } {
  if (Buffer.byteLength(text) <= bytes) return { text, clipped: false };
  let clipped = Buffer.from(text).subarray(0, bytes).toString("utf8");
  if (clipped.endsWith("\uFFFD")) clipped = clipped.slice(0, -1);
  return { text: clipped, clipped: true };
}

/** Strict UTF-8; a read cut off at a limit may end inside a character, which is not an error. */
function decodeUtf8(buffer: Buffer, cutOff: boolean): string | undefined {
  for (let drop = 0; drop <= (cutOff ? 3 : 0); drop++) {
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        buffer.subarray(0, buffer.length - drop),
      );
    } catch {
      // Try again one byte shorter.
    }
  }
  return undefined;
}

const within = (root: string, path: string): string | undefined => {
  const inside = relative(root, path);
  return inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)
    ? undefined
    : inside;
};

async function resolveOne(
  workspace: string,
  added: readonly string[],
  stateDirectory: string | undefined,
  ref: AttachmentRef,
  budget: number,
  attachHar: HarAttacher | undefined,
): Promise<{ ok: true; block: string; bytes: number } | { ok: false; reason: string }> {
  const label = ref.path;
  let real: string;
  try {
    real = await realpath(resolve(workspace, ref.path));
  } catch {
    return { ok: false, reason: `${label}: no such file` };
  }
  // A relative path means the workspace; only an absolute one may name an added root.
  const root = [workspace, ...(isAbsolute(ref.path) ? added : [])].find(
    (candidate) => within(candidate, real) !== undefined,
  );
  const inside = root === undefined ? undefined : within(root, real);
  if (root === undefined || inside === undefined)
    return { ok: false, reason: `${label}: outside the workspace` };
  const slash = inside.split(sep).join("/");
  const shown = root === workspace ? slash : real;
  if (insideSypiState(real, stateDirectory))
    return { ok: false, reason: `${label}: SyPi's own state is not available to attach` };
  if (slash === ".git" || slash.startsWith(".git/"))
    return { ok: false, reason: `${label}: not available to attach` };
  const ignored = await gitIgnored(root, slash);
  if (ignored !== undefined) return { ok: false, reason: `${label}: ${ignored}` };

  if (attachHar && slash.toLowerCase().endsWith(".har")) {
    if (ref.from !== undefined)
      return { ok: false, reason: `${label}: a HAR file has no line ranges` };
    let whole: { buffer: Buffer; more: boolean };
    try {
      whole = await readHead(real, MAX_HAR_BYTES);
    } catch {
      return { ok: false, reason: `${label}: not a readable file` };
    }
    if (whole.more) return { ok: false, reason: `${label}: HAR file too large` };
    const decodedHar = decodeUtf8(whole.buffer, false);
    if (decodedHar === undefined) return { ok: false, reason: `${label}: not UTF-8 text` };
    const kept = attachHar(shown, decodedHar);
    if (typeof kept === "string") return { ok: false, reason: `${label}: ${kept}` };
    return { ok: true, bytes: 0, block: harBlock({ path: shown, entries: kept.entries }) };
  }

  const ranged = ref.from !== undefined;
  let raw: { buffer: Buffer; more: boolean };
  try {
    raw = await readHead(real, ranged ? MAX_RANGE_SOURCE_BYTES : MAX_ATTACHMENT_BYTES);
  } catch {
    return { ok: false, reason: `${label}: not a readable file` };
  }
  if (raw.buffer.includes(0)) return { ok: false, reason: `${label}: binary file` };
  const decoded = decodeUtf8(raw.buffer, raw.more);
  if (decoded === undefined) return { ok: false, reason: `${label}: not UTF-8 text` };
  let text = decoded;
  let truncated = raw.more;
  if (ranged) {
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (raw.more && ref.to !== undefined && ref.to > lines.length - 1)
      return { ok: false, reason: `${label}: file too large for that line range` };
    if (ref.from > lines.length)
      return { ok: false, reason: `${label}: the file has ${lines.length} lines` };
    text = lines.slice(ref.from - 1, ref.to ?? ref.from).join("\n");
    truncated = false;
  }
  const cap = Math.min(MAX_ATTACHMENT_BYTES, budget);
  const fitted = clipBytes(text, cap);
  if (fitted.clipped && cap === budget && budget < MAX_ATTACHMENT_BYTES)
    return { ok: false, reason: `${label}: the prompt's attachments are too large` };
  return {
    ok: true,
    bytes: Buffer.byteLength(fitted.text),
    block: fileBlock({
      path: shown,
      ...(ranged ? { from: ref.from, to: ref.to ?? ref.from } : {}),
      truncated: truncated || fitted.clipped,
      content: fitted.text,
    }),
  };
}

/**
 * Reads each mentioned file as attached context. Every reference must name a regular text file
 * inside `workspaceRoot` (or an added root, by absolute path) that the ignore rules leave visible; the first one that does
 * not refuses the whole set, so a prompt never goes out with silently missing context.
 */
export async function resolveAttachments(
  workspaceRoot: string,
  refs: readonly AttachmentRef[],
  attachHar?: HarAttacher,
  /** Physical roots the session added; an absolute path inside one may be mentioned. */
  addedRoots: readonly string[] = [],
  stateDirectory?: string,
): Promise<AttachmentResult> {
  const root = await realpath(workspaceRoot);
  const blocks: string[] = [];
  let budget = MAX_ATTACHED_BYTES;
  for (const ref of refs) {
    const one = await resolveOne(root, addedRoots, stateDirectory, ref, budget, attachHar);
    if (!one.ok) return one;
    budget -= one.bytes;
    blocks.push(one.block);
  }
  return { ok: true, blocks };
}
