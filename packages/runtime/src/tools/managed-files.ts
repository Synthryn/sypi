import { createManagedFileContext } from "./managed-files/context.ts";
import { createWriteOperations } from "./managed-files/write.ts";
import { createReadOperations } from "./managed-files/read.ts";
import { createSearchOperations } from "./managed-files/search.ts";
import { createExtraReadOperations } from "./managed-files/extra-read.ts";
import { createEditOperation } from "./managed-files/edit.ts";
import { createPatchSetOperation } from "./managed-files/patchset.ts";
import { filePath } from "./managed-files/identity.ts";
import { noteRead, noteSeenAll, seenKey } from "./managed-files/seen.ts";
import { runToolsFor } from "../agent/run-tools.ts";
import { runEditFormat, runFileView } from "./edit-formats/index.ts";
import { executeHar } from "./har/execute.ts";
import type { HarArguments } from "./har/tool.ts";
import { type FileReadRange } from "./file-read.ts";
import { capLines } from "./line-cap.ts";
import { prepareCommandAddresses } from "../addresses/command.ts";
import type { CommandToolCall } from "../agent/file-tool-prepare.ts";
import {
  editAddress,
  isAddressPath,
  readAddress,
  searchAddress,
  writeAddress,
} from "../addresses/execute.ts";
import { plainTarget, readTarget, selects, type FileTarget } from "../addresses/file-select.ts";
import { AddressError } from "../addresses/types.ts";
import {
  type ManagedFileToolPort,
  type ManagedFileToolResult,
  type ManagedFileToolsInput,
} from "./managed-files/types.ts";

export async function createManagedFileTools(
  input: ManagedFileToolsInput,
): Promise<ManagedFileToolPort> {
  const ctx = await createManagedFileContext(input);
  const { options, execution, scope, writeEnabled } = ctx;
  const { addresses } = options;
  const { replace, write } = createWriteOperations(ctx);
  const { read, skillResources } = createReadOperations(ctx);
  const { search, workspaceSearch } = createSearchOperations(ctx);
  const { readSpecial, glob } = createExtraReadOperations(ctx);
  const editOne = createEditOperation(ctx, replace);
  const patchSet = createPatchSetOperation(ctx, {
    edit: editOne,
    ...(writeEnabled ? { write } : {}),
  });
  const sessionKey = (path: string): string =>
    seenKey(scope.identity.sessionId, filePath(ctx.root, path).path);
  const edit = (editInput: Parameters<typeof editOne>[0]) =>
    runEditFormat(execution.runId) === "patchset" ? patchSet(editInput) : editOne(editInput);
  const addressDeps = options.addresses
    ? {
        ...options.addresses,
        journal: options.journal,
        scope,
        originals: options.originalStore,
        editFormat: () => runEditFormat(execution.runId),
        fileView: (text: string) => runFileView(execution.runId, text),
      }
    : undefined;
  const tools = {
    ...(skillResources ? { skillResources } : {}),
    ...(options.askUser === true ? { askUser: true as const } : {}),
    ...(addresses
      ? { prepareCommand: (call: CommandToolCall) => prepareCommandAddresses(addresses, call) }
      : {}),
    ...(addresses
      ? {
          writeTier: (path: string) => {
            if (!isAddressPath(path)) return "read" as const;
            try {
              return addresses.runtime.tier(addresses.run, path, "write");
            } catch {
              return "read" as const;
            }
          },
        }
      : {}),
    ...(options.originalStore ? { originals: options.originalStore } : {}),
    read: async function plainRead(readInput: {
      readonly callId: string;
      readonly path: string;
      readonly range?: FileReadRange;
    }): Promise<ManagedFileToolResult> {
      // The file callback must not re-enter the address check: `@./@types/x` names the file `@types/x`.
      const readFile = async (fileInput: typeof readInput): Promise<ManagedFileToolResult> => {
        const result = await read(fileInput);
        if (result.status !== "completed" || result.operation !== "read") return result;
        noteSeenAll(sessionKey(fileInput.path), result.revision);
        return { ...result, text: runFileView(execution.runId, result.text) };
      };
      // Selectors read the file through the same gate, once: the callback never re-enters this check.
      const readSelected = async (target: FileTarget): Promise<ManagedFileToolResult> => {
        let whole: { readonly revision: string; readonly text: string } | undefined;
        const result = await readTarget(
          {
            whole: async (path) => {
              const got = await read({ callId: readInput.callId, path });
              if (got.status === "completed" && got.operation === "read") whole = got;
              return got;
            },
            view: (text) => runFileView(execution.runId, text),
          },
          target,
        );
        // A `?q=` query shows a derived value, not the file's lines.
        if (whole && result.status === "completed" && Object.keys(target.query).length === 0)
          noteRead(sessionKey(target.path), whole.revision, whole.text, target.range?.parts ?? []);
        return result;
      };
      const readTargeted = (target: FileTarget): Promise<ManagedFileToolResult> =>
        selects(target) ? readSelected(target) : readFile({ ...readInput, path: target.path });
      if (addressDeps && isAddressPath(readInput.path))
        return readAddress(addressDeps, readInput, readTargeted);
      const special = await readSpecial(readInput);
      if (special) return special;
      const target = plainTarget(ctx.root, readInput.path);
      if (target instanceof AddressError) return { status: "rejected", reason: target.message };
      return target === undefined ? readFile(readInput) : readSelected(target);
    },
    search: (searchInput: Parameters<typeof search>[0]) =>
      addressDeps && isAddressPath(searchInput.path)
        ? searchAddress(addressDeps, searchInput, (path) => search({ ...searchInput, path }))
        : search(searchInput),
    har: async ({ callId, args }: { readonly callId: string; readonly args: HarArguments }) => {
      const sources = runToolsFor(options.journal)?.hars;
      return sources
        ? executeHar({
            journal: options.journal,
            scope,
            originals: options.originalStore,
            sources,
            callId,
            args,
          })
        : ({ status: "denied", reason: "policy" } as const);
    },
    workspaceSearch,
    glob,
    edit: (editInput: Parameters<typeof edit>[0]) =>
      addressDeps && isAddressPath(editInput.path)
        ? editAddress(addressDeps, editInput, (path) => edit({ ...editInput, path }))
        : edit(editInput),
    ...(writeEnabled
      ? {
          write: (writeInput: Parameters<typeof write>[0]) =>
            addressDeps && isAddressPath(writeInput.path)
              ? writeAddress(addressDeps, writeInput, (path) => write({ ...writeInput, path }))
              : write(writeInput),
        }
      : {}),
  };
  return Object.freeze({
    ...tools,
    read: async (readInput: Parameters<typeof tools.read>[0]) =>
      capReadText(await tools.read(readInput)),
  });
}

/** Cuts the lines of a text result that pass the line limit; the stored original keeps them whole. */
function capReadText(result: ManagedFileToolResult): ManagedFileToolResult {
  if (
    result.status !== "completed" ||
    (result.operation !== "read" &&
      !(result.operation === "read-range" && result.encoding === "utf-8"))
  )
    return result;
  const text = capLines(result.text);
  return text === result.text ? result : { ...result, text };
}
