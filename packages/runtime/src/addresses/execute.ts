import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { parseMetaAddress } from "../../../protocol/src/meta-address.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type { OriginalStore } from "../artifacts/originals.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";
import { MAX_FILE_READ_BYTES } from "../tools/file-read.ts";
import { finish } from "../tools/managed-files/intent.ts";
import type { ManagedFileToolResult } from "../tools/managed-files/types.ts";
import type { AddressRuntime } from "./runtime.ts";
import { AddressError, type AddressRun } from "./types.ts";

/** A model path is an address when it starts with `@`; `@./name` is the escape for a file. */
export const isAddressPath = (path: string): boolean => path.startsWith("@");

export interface AddressToolDeps {
  readonly runtime: AddressRuntime;
  readonly run: AddressRun;
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly originals?: OriginalStore | undefined;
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
  if (outcome.failed === undefined && deps.originals && intent.effect) {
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
 * An `AddressError` when the escape carries selectors a file cannot take.
 */
function fileEscape(deps: AddressToolDeps, path: string): string | AddressError | undefined {
  const parsed = parseMetaAddress(path, deps.runtime.kinds(deps.run));
  if (!parsed.ok) {
    if (parsed.unknownKind !== true) return undefined;
    const full = resolve(deps.run.workspaceRoot, path);
    return full.startsWith(`${resolve(deps.run.workspaceRoot)}${sep}`) && existsSync(full)
      ? path
      : undefined;
  }
  if (parsed.address.kind !== "file") return undefined;
  const { path: parts, range, query } = parsed.address;
  return range !== undefined || Object.keys(query).length > 0
    ? new AddressError("@./ names a plain file; select bytes with the range argument")
    : parts.join("/");
}

export async function readAddress(
  deps: AddressToolDeps,
  input: {
    readonly callId: string;
    readonly path: string;
    readonly range?: { readonly offset: number; readonly length: number };
  },
  readFile: (path: string) => Promise<ManagedFileToolResult>,
): Promise<ManagedFileToolResult> {
  const file = fileEscape(deps, input.path);
  if (typeof file === "string") return readFile(file);
  const operation: ControlObject = {
    kind: "address-read",
    address: input.path,
    ...(input.range ? { offset: input.range.offset, length: input.range.length } : {}),
  };
  return journaled(deps, input.callId, operation, async () => {
    try {
      if (file !== undefined) throw file;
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
  const file = fileEscape(deps, input.path);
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
      const bytes = Buffer.from(await deps.runtime.read(deps.run, input.path));
      const window = bytes.subarray(input.range.offset, input.range.offset + input.range.length);
      const needle = Buffer.from(input.query);
      const matches: number[] = [];
      let at = window.indexOf(needle);
      while (at !== -1 && matches.length < input.maxResults) {
        matches.push(input.range.offset + at);
        at = window.indexOf(needle, at + Math.max(1, needle.length));
      }
      return {
        result: {
          status: "completed",
          operation: "search",
          offset: input.range.offset,
          requestedBytes: input.range.length,
          bytesRead: window.length,
          matches,
          truncated: at !== -1,
        },
      };
    } catch (error) {
      return rejected(error);
    }
  });
}

export async function writeAddress(
  deps: AddressToolDeps,
  input: {
    readonly callId: string;
    readonly path: string;
    readonly mode: "create" | "replace";
    readonly content: string;
  },
): Promise<ManagedFileToolResult> {
  const digest = `sha256:${createHash("sha256").update(input.content).digest("hex")}`;
  const operation: ControlObject = {
    kind: "address-write",
    address: input.path,
    mode: input.mode,
    contentDigest: digest,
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
