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
import { type ManagedFileToolPort, type ManagedFileToolsInput } from "./managed-files/types.ts";

export async function createManagedFileTools(
  input: ManagedFileToolsInput,
): Promise<ManagedFileToolPort> {
  const ctx = await createManagedFileContext(input);
  const { options, execution, scope, writeEnabled } = ctx;
  const { replace, write } = createWriteOperations(ctx);
  const { read, skillResources } = createReadOperations(ctx);
  const { search, workspaceSearch } = createSearchOperations(ctx);
  const edit = createEditOperation(ctx, replace);
  return Object.freeze({
    ...(skillResources ? { skillResources } : {}),
    ...(options.askUser === true ? { askUser: true as const } : {}),
    ...(options.originalStore ? { originals: options.originalStore } : {}),
    read: async (readInput: {
      readonly callId: string;
      readonly path: string;
      readonly range?: FileReadRange;
    }) => {
      const result = await read(readInput);
      return result.status === "completed" && result.operation === "read"
        ? { ...result, text: modelFileView(runEditFormat(execution.runId), result.text) }
        : result;
    },
    search,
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
    ...(writeEnabled ? { write } : {}),
  });
}
