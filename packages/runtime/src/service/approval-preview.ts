import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { showForApproval } from "../redaction/hidden-text.ts";
import type { Redactor } from "../redaction/redactor.ts";
import { patchOf, splitHunks, type HunkSet } from "./approval-hunks.ts";

/** What a file write would change, as unified-diff hunks, shown with an approval request. */
export interface ApprovalPreview {
  /** `---`/`+++` header lines, then one `@@` block per hunk; secrets masked, cut at the bounds below. */
  readonly patch: string;
  /** The lines the change adds and removes, counted before any cut. */
  readonly added: number;
  readonly removed: number;
  /** The patch was cut at the line or size bound; the counts still describe the whole change. */
  readonly truncated: boolean;
  /** Hunks (zero-based) whose drawn lines hide a secret; they can be kept or dropped but not rewritten. */
  readonly masked?: readonly number[];
  /** Present when the change leaves fewer than half the file's lines: its length before and after. */
  readonly shrinks?: { readonly from: number; readonly to: number };
}

/** Largest file read to work out a change, and the most hunk lines and characters kept. */
const PREVIEW_MAX_FILE_BYTES = 1024 * 1024;
export const PREVIEW_MAX_LINES = 2000;
const PREVIEW_MAX_CHARS = 200_000;

/** The hunks from `before` to `after` as one patch; `undefined` when they are equal. */
export function changePreview(
  path: string,
  before: string,
  after: string,
): ApprovalPreview | undefined {
  const set = splitHunks(before, after);
  if (set === undefined) return undefined;
  const [file, plus, ...body] = patchOf(path, set).split("\n");
  const kept: string[] = [];
  let chars = 0;
  let rows = 0;
  let cut = false;
  for (const line of body) {
    // A hunk header is free; the bounds count the lines a person reads.
    const header = line.startsWith("@@ ");
    if (!header && (rows >= PREVIEW_MAX_LINES || chars + line.length > PREVIEW_MAX_CHARS)) {
      cut = true;
      break;
    }
    kept.push(line);
    if (!header) {
      rows++;
      chars += line.length + 1;
    }
  }
  const kinds = set.hunks.flatMap((hunk) => hunk.lines.map((row) => row.kind));
  return {
    patch: [file, plus, ...kept].join("\n"),
    added: kinds.filter((kind) => kind === "+").length,
    removed: kinds.filter((kind) => kind === "-").length,
    truncated: cut,
  };
}

const memo = new WeakMap<object, ApprovalPreview | null>();

interface PreviewTarget {
  readonly path: string;
  readonly resourcePath: string;
  readonly expectedRevision?: string | null;
  readonly replacement: string;
}

/**
 * The change an approved write would make: the file as it is now against the replacement, worked
 * out once per request (so the request the client answers is the request it was shown). A file that
 * does not exist yet is a creation. Nothing when the file cannot be read, is too large, or is no
 * longer the revision the request was made against.
 */
export function approvalPreview(
  key: object,
  operation: string | undefined,
  target: PreviewTarget,
  redactor: Redactor,
): ApprovalPreview | undefined {
  const known = memo.get(key);
  if (known !== undefined) return known ?? undefined;
  const made =
    operation === undefined || operation === "read" ? undefined : compute(target, redactor);
  memo.set(key, made ?? null);
  return made;
}

/** The file's text as the request saw it; `undefined` when it cannot be read, is too large or has moved on. */
function readBefore(target: PreviewTarget): string | undefined {
  try {
    if (statSync(target.resourcePath).size > PREVIEW_MAX_FILE_BYTES) return undefined;
    const bytes = readFileSync(target.resourcePath);
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    // Only a content revision can be checked; a write bound to the file's identity is shown as it is.
    const revision = target.expectedRevision;
    if (typeof revision === "string" && revision.startsWith("sha256:") && revision !== digest)
      return undefined;
    return bytes.toString("utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "" : undefined;
  }
}

/**
 * The hunks a person may review one by one: present only for a change the preview shows whole,
 * with more than one hunk. Hunk `n` here is hunk `n` of the preview's patch.
 */
export function reviewableHunks(target: PreviewTarget): HunkSet | undefined {
  const before = readBefore(target);
  if (before === undefined) return undefined;
  const set = splitHunks(before, target.replacement);
  if (set === undefined || set.hunks.length < 2) return undefined;
  const preview = changePreview(target.path, before, target.replacement);
  return preview === undefined || preview.truncated ? undefined : set;
}

/** Hunks whose lines differ between the raw patch and its masked copy. */
function maskedHunks(raw: string, shown: string): number[] {
  const rawRows = raw.split("\n");
  const shownRows = shown.split("\n");
  const out: number[] = [];
  let hunk = -1;
  rawRows.forEach((row, index) => {
    if (row.startsWith("@@ ")) hunk++;
    if (hunk >= 0 && shownRows[index] !== row && out.at(-1) !== hunk) out.push(hunk);
  });
  // Rows moved or merged by the masking: no hunk can be shown faithfully.
  return rawRows.length === shownRows.length ? out : Array.from({ length: hunk + 1 }, (_, i) => i);
}

// shortcut: counts lines only, so a fragment replacing a one-line file is not flagged; compare
// characters too if minified files turn out to matter.
const lineCount = (text: string): number =>
  text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

function compute(target: PreviewTarget, redactor: Redactor): ApprovalPreview | undefined {
  const before = readBefore(target);
  if (before === undefined) return undefined;
  const preview = changePreview(target.path, before, target.replacement);
  if (preview === undefined) return undefined;
  const patch = redactor.approvalPatch(target.path, preview.patch);
  const masked = maskedHunks(preview.patch, patch);
  const from = lineCount(before);
  const to = lineCount(target.replacement);
  return {
    ...preview,
    patch,
    ...(masked.length === 0 ? {} : { masked }),
    ...(to * 2 < from ? { shrinks: { from, to } } : {}),
  };
}

/** What a messaging channel offers an approval with; only words that are not `partial` may be answered there. */
interface ChannelSummary {
  readonly summary: string;
  readonly partial: boolean;
}

/** `words` for a channel, hidden characters written out; `partial` too when masking a secret hid some of them. */
export function channelSummary(words: string, redactor: Redactor, partial = false): ChannelSummary {
  const masked = redactor.text("transcript", words);
  return { summary: showForApproval(masked, "\t\n"), partial: partial || masked !== words };
}

/** A file approval for a channel: the path and, unless it only reads, the change its card shows. */
export function fileSummary(
  operation: string,
  path: string,
  preview: ApprovalPreview | undefined,
  redactor: Redactor,
): ChannelSummary {
  const words = `${operation} ${path}`;
  if (operation === "read") return channelSummary(words, redactor);
  if (preview === undefined) return channelSummary(words, redactor, true);
  // The patch's first two lines name the file again.
  const change = preview.patch.split("\n").slice(2).join("\n");
  return channelSummary(
    `${words}\n${change}`,
    redactor,
    preview.truncated || preview.masked !== undefined,
  );
}
