import { createManagedFileContext } from "./managed-files/context.ts";
import { createWriteOperations } from "./managed-files/write.ts";
import { createReadOperations } from "./managed-files/read.ts";
import { createSearchOperations } from "./managed-files/search.ts";
import { createEditOperation } from "./managed-files/edit.ts";
import { runToolsFor } from "../agent/run-tools.ts";
import { modelFileView, runEditFormat } from "./edit-formats/index.ts";
import { executeHar } from "./har/execute.ts";
import type { HarArguments } from "./har/tool.ts";
import { type FileReadRange } from "./file-read.ts";
import { isAddressPath, readAddress, searchAddress, writeAddress } from "../addresses/execute.ts";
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
  const { replace, write } = createWriteOperations(ctx);
  const { read, skillResources } = createReadOperations(ctx);
  const { search, workspaceSearch } = createSearchOperations(ctx);
  const edit = createEditOperation(ctx, replace);
  const addressDeps = options.addresses
    ? {
        ...options.addresses,
        journal: options.journal,
        scope,
        originals: options.originalStore,
      }
    : undefined;
  return Object.freeze({
    ...(skillResources ? { skillResources } : {}),
    ...(options.askUser === true ? { askUser: true as const } : {}),
    ...(options.originalStore ? { originals: options.originalStore } : {}),
    read: async function plainRead(readInput: {
      readonly callId: string;
      readonly path: string;
      readonly range?: FileReadRange;
    }): Promise<ManagedFileToolResult> {
      // The file callback must not re-enter the address check: `@./@types/x` names the file `@types/x`.
      const readFile = async (fileInput: typeof readInput): Promise<ManagedFileToolResult> => {
        const result = await read(fileInput);
        return result.status === "completed" && result.operation === "read"
          ? { ...result, text: modelFileView(runEditFormat(execution.runId), result.text) }
          : result;
      };
      return addressDeps && isAddressPath(readInput.path)
        ? readAddress(addressDeps, readInput, (path) => readFile({ ...readInput, path }))
        : readFile(readInput);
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
    edit,
    ...(writeEnabled
      ? {
          write: (writeInput: Parameters<typeof write>[0]) =>
            addressDeps && isAddressPath(writeInput.path)
              ? writeAddress(addressDeps, writeInput)
              : write(writeInput),
        }
      : {}),
  });
}
