import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { parseMetaAddress, splitSelectors } from "../../../protocol/src/meta-address.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type { OriginalStore } from "../artifacts/originals.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";
import { MAX_FILE_READ_BYTES } from "../tools/file-read.ts";
import { modelFileView, type EditFormat } from "../tools/edit-formats/index.ts";
import { resolveEdit } from "../tools/edit-formats/resolve.ts";
import { finish } from "../tools/managed-files/intent.ts";
import type { ManagedFileToolResult } from "../tools/managed-files/types.ts";
import { ADDRESS_READ_ONLY, type AddressRuntime } from "./runtime.ts";
import type { FileTarget } from "./file-select.ts";
import { AddressError, type AddressRun } from "./types.ts";

/** A model path is an address when it starts with `@`; `@./name` is the escape for a file. */
export const isAddressPath = (path: string): boolean => path.startsWith("@");

export interface AddressToolDeps {
  readonly runtime: AddressRuntime;
  readonly run: AddressRun;
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly originals?: OriginalStore | undefined;
  /** The run's edit format, read when an edit arrives (it is set per turn). */
  readonly editFormat?: (() => EditFormat) | undefined;
  /** What the model reads of a file's text; defaults to its edit format's view. */
  readonly fileView?: ((text: string) => string) | undefined;
}

type Outcome = { readonly result: ManagedFileToolResult; readonly failed?: true };

const rejected = (error: unknown): Outcome => ({
  result: {
    status: "rejected",
    reason: error instanceof AddressError ? error.message : "the address could not be resolved",
  },
  failed: true,
});

/** Runs one address call as a journaled effect, like the other tools: intent, work, original, result. */
async function journaled(
  deps: AddressToolDeps,
  callId: string,
  operation: ControlObject,
  work: () => Promise<Outcome>,
): Promise<ManagedFileToolResult> {
  const intent = await deps.journal.recordIntent(deps.scope, callId, operation);
  if (!intent.created) return { status: "reconcile", reason: "prior-effect" };
  let outcome: Outcome;
  try {
    outcome = await work();
  } catch (error) {
    outcome = rejected(error);
  }
  // A failed call keeps its original too: the card names the address and says why it was refused.
  if (deps.originals && intent.effect) {
    try {
      await deps.originals.capture(intent.effect, { operation, result: outcome.result });
    } catch {
      // The transcript card is a convenience; the model still gets the result.
    }
  }
  const settled = await finish(
    deps.journal,
    deps.scope,
    callId,
    outcome.failed === undefined ? "completed" : "failed",
  );
  return settled ? outcome.result : { status: "reconcile", reason: "result-unavailable" };
}

/** The window the model asked for (bytes of the rendered text), or the first 64 KiB. */
function windowed(
  text: string,
  range: { readonly offset: number; readonly length: number } | undefined,
): ManagedFileToolResult {
  const bytes = Buffer.from(text);
  const offset = range?.offset ?? 0;
  const length = range?.length ?? MAX_FILE_READ_BYTES;
  const slice = bytes.subarray(offset, offset + length);
  return {
    status: "completed",
    operation: "read-range",
    offset,
    requestedBytes: length,
    bytesRead: slice.length,
    eof: offset + length >= bytes.length,
    encoding: "utf-8",
    text: slice.toString("utf8"),
  };
}

/**
 * The plain file a path names instead of an address: the `@./name` escape, or an `@`-prefixed path
 * whose first segment is no registered kind and that exists in the workspace (`@types/x.d.ts`).
 * The escape carries the same `:lines`, `:raw` and `?query` selectors as any plain file path; an
 * unquoted one is split again here because the address parser trims sentence punctuation (`?q=.a[0]`).
 */
function fileEscape(deps: AddressToolDeps, path: string): FileTarget | AddressError | undefined {
  const parsed = parseMetaAddress(path, deps.runtime.kinds(deps.run));
  if (!parsed.ok) {
    if (parsed.unknownKind !== true) return undefined;
    const full = resolve(deps.run.workspaceRoot, path);
    return full.startsWith(`${resolve(deps.run.workspaceRoot)}${sep}`) && existsSync(full)
      ? { path, query: {} }
      : undefined;
  }
  if (parsed.address.kind !== "file") return undefined;
  if (!path.startsWith("@./")) {
    const { path: parts, range, query } = parsed.address;
    return { path: parts.join("/"), query, ...(range ? { range } : {}) };
  }
  const split = splitSelectors(path.slice(3));
  return "error" in split ? new AddressError(split.error) : split;
}

/** `fileEscape` for search and edit, which take no line or query selectors on a file. */
function plainFile(deps: AddressToolDeps, path: string): string | AddressError | undefined {
  const escape = fileEscape(deps, path);
  if (escape === undefined || escape instanceof AddressError) return escape;
  return escape.range !== undefined || Object.keys(escape.query).length > 0
    ? new AddressError("@./ names a plain file; select bytes with the range argument")
    : escape.path;
}

export async function readAddress(
  deps: AddressToolDeps,
  input: {
    readonly callId: string;
    readonly path: string;
    readonly range?: { readonly offset: number; readonly length: number };
  },
  readFile: (target: FileTarget) => Promise<ManagedFileToolResult>,
): Promise<ManagedFileToolResult> {
  const file = fileEscape(deps, input.path);
  if (file !== undefined && !(file instanceof AddressError)) return readFile(file);
  const operation: ControlObject = {
    kind: "address-read",
    address: input.path,
    ...(input.range ? { offset: input.range.offset, length: input.range.length } : {}),
  };
  return journaled(deps, input.callId, operation, async () => {
    try {
      if (file !== undefined) throw file;
      // A whole read of a file the model may edit carries the revision an edit needs.
      const editable = input.range ? undefined : await deps.runtime.editable(deps.run, input.path);
      if (editable !== undefined)
        return {
          result: {
            status: "completed",
            operation: "read",
            text: (
              deps.fileView ?? ((text) => modelFileView(deps.editFormat?.() ?? "whole", text))
            )(editable.text),
            revision: editable.revision,
          },
        };
      return { result: windowed(await deps.runtime.read(deps.run, input.path), input.range) };
    } catch (error) {
      return rejected(error);
    }
  });
}

export async function searchAddress(
  deps: AddressToolDeps,
  input: {
    readonly callId: string;
    readonly path: string;
    readonly query: string;
    readonly range: { readonly offset: number; readonly length: number };
    readonly maxResults: number;
  },
  searchFile: (path: string) => Promise<ManagedFileToolResult>,
): Promise<ManagedFileToolResult> {
  const file = plainFile(deps, input.path);
  if (typeof file === "string") return searchFile(file);
  const operation: ControlObject = {
    kind: "address-search",
    address: input.path,
    offset: input.range.offset,
    length: input.range.length,
    query: input.query,
    maxResults: input.maxResults,
  };
  return journaled(deps, input.callId, operation, async () => {
    try {
      if (file !== undefined) throw file;
      const needle = Buffer.from(input.query);
      const scan = (text: string) => {
        const window = Buffer.from(text).subarray(
          input.range.offset,
          input.range.offset + input.range.length,
        );
        const found: number[] = [];
        let at = window.indexOf(needle);
        while (at !== -1 && found.length < input.maxResults) {
          found.push(input.range.offset + at);
          at = window.indexOf(needle, at + Math.max(1, needle.length));
        }
        return { found, bytes: window.length, more: at !== -1 };
      };
      // A glob (`@out/*.md`) or a file-backed container (`@out`) searches each of its entries.
      const found = await deps.runtime.entries(deps.run, input.path);
      if (found !== undefined) {
        const { entries } = found;
        const matches: { path: string; offset: number }[] = [];
        let bytesRead = 0;
        let truncated = found.more;
        for (const entry of entries) {
          const hit = scan(entry.text);
          bytesRead += hit.bytes;
          for (const offset of hit.found) {
            if (matches.length >= input.maxResults) truncated = true;
            else matches.push({ path: entry.address, offset });
          }
          truncated ||= hit.more;
        }
        return {
          result: {
            status: "completed",
            operation: "workspace-search",
            exclusions: [],
            entriesVisited: entries.length,
            filesScanned: entries.length,
            bytesRead,
            matches,
            diagnostics: [],
            truncated,
          },
        };
      }
      // A located file is searched as the file itself, not as the clipped text a reader shows.
      const hit = scan(
        deps.runtime.readLocated(deps.run, input.path) ??
          (await deps.runtime.read(deps.run, input.path)),
      );
      return {
        result: {
          status: "completed",
          operation: "search",
          offset: input.range.offset,
          requestedBytes: input.range.length,
          bytesRead: hit.bytes,
          matches: hit.found,
          truncated: hit.more,
        },
      };
    } catch (error) {
      return rejected(error);
    }
  });
}

/** The workspace file an address locates under a workspace-scope policy, as the file tools name it. */
function workspaceTarget(deps: AddressToolDeps, path: string): string | undefined {
  try {
    const located = deps.runtime.workspaceFile(deps.run, path);
    return located === undefined ? undefined : relative(deps.run.workspaceRoot, located);
  } catch {
    return undefined;
  }
}

export async function writeAddress(
  deps: AddressToolDeps,
  input: {
    readonly callId: string;
    readonly path: string;
    readonly mode: "create" | "replace";
    readonly content: string;
  },
  writeFile: (path: string) => Promise<ManagedFileToolResult>,
): Promise<ManagedFileToolResult> {
  const target = workspaceTarget(deps, input.path);
  if (target !== undefined && deps.run.writes) return writeFile(target);
  const digest = `sha256:${createHash("sha256").update(input.content).digest("hex")}`;
  const operation: ControlObject = {
    kind: "address-write",
    address: input.path,
    mode: input.mode,
    contentDigest: digest,
    // A mid-task reply is the person's to read, so the call keeps its text for the transcript.
    ...(deps.runtime.isReply(deps.run, input.path) ? { reply: input.content } : {}),
  };
  return journaled(deps, input.callId, operation, async () => {
    try {
      const review = await deps.runtime.write(deps.run, input.path, input.content, input.mode);
      return {
        result: {
          status: "completed",
          operation: "write",
          mode: input.mode,
          revision: digest,
          review,
        },
      };
    } catch (error) {
      return rejected(error);
    }
  });
}

/** Edits a located-file address (an artifact): the new text is checked against the revision the model read. */
export async function editAddress(
  deps: AddressToolDeps,
  input: {
    readonly callId: string;
    readonly path: string;
    readonly expectedRevision: string;
    readonly replacement: string;
  },
  editFile: (path: string) => Promise<ManagedFileToolResult>,
): Promise<ManagedFileToolResult> {
  const file = plainFile(deps, input.path);
  if (typeof file === "string") return editFile(file);
  const target = workspaceTarget(deps, input.path);
  if (target !== undefined && deps.run.writes) return editFile(target);
  const operation: ControlObject = {
    kind: "address-edit",
    address: input.path,
    expectedRevision: input.expectedRevision,
    replacementDigest: `sha256:${createHash("sha256").update(input.replacement).digest("hex")}`,
  };
  return journaled(deps, input.callId, operation, async () => {
    try {
      if (file !== undefined) throw file;
      if (!deps.run.writes) throw new AddressError(ADDRESS_READ_ONLY);
      const current = await deps.runtime.editable(deps.run, input.path);
      if (current === undefined)
        throw new AddressError(
          `${input.path} cannot be edited; only an existing artifact (@out/<name>) or a file-backed address can`,
        );
      const resolved = resolveEdit({
        format: deps.editFormat?.() ?? "whole",
        current: Buffer.from(current.text),
        currentRevision: current.revision,
        expectedRevision: input.expectedRevision,
        payload: input.replacement,
      });
      if (resolved.status === "stale") return { result: resolved, failed: true };
      if (resolved.status === "rejected") return rejected(new AddressError(resolved.reason));
      await deps.runtime.write(deps.run, input.path, resolved.text, "replace");
      return {
        result: {
          status: "completed",
          operation: "edit",
          revision: `sha256:${createHash("sha256").update(resolved.text).digest("hex")}`,
        },
      };
    } catch (error) {
      return rejected(error);
    }
  });
}
