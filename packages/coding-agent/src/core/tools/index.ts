import { withBuiltInToolCard } from "../tui/built-in-tool-card.ts";
import { type BashToolOptions, createBashTool, createBashToolDefinition } from "./bash.ts";
import { createEditTool, createEditToolDefinition, type EditToolOptions } from "./edit.ts";
import { createFindTool, createFindToolDefinition, type FindToolOptions } from "./find.ts";
import { createGrepTool, createGrepToolDefinition, type GrepToolOptions } from "./grep.ts";
import { createLsTool, createLsToolDefinition, type LsToolOptions } from "./ls.ts";
import { createReadTool, createReadToolDefinition, type ReadToolOptions } from "./read.ts";
import { createWriteTool, createWriteToolDefinition, type WriteToolOptions } from "./write.ts";

export {
  createSubagentToolAdapter,
  createSubagentToolDefinition,
  subagentToolParameters,
  type SubagentToolAdapter,
  type SubagentToolAdapterOptions,
  type SubagentToolDetails,
  type SubagentToolParams,
  type SubagentToolResult,
} from "./subagent.ts";
export {
  askUserParameters,
  createAskUserToolAdapter,
  createAskUserToolDefinition,
  normalizeAskQuestion,
  validateAsk,
  type AskDetails,
  type AskUserToolAdapter,
  type AskUserToolAdapterOptions,
  type AskOption,
  type AskOutcome,
  type AskQuestion,
  type AskUserParams,
  type AskUserToolOptions,
} from "./ask-user.ts";
export {
  applyParsedPatch,
  ApplyPatchError,
  applyUpdatePatch,
  createApplyPatchTool,
  createApplyPatchToolDefinition,
  isApplyPatchModel,
  parseApplyPatch,
  type AppliedPatchChange,
  type ApplyPatchOperation,
  type ApplyPatchOptions,
  type ApplyPatchToolDetails,
  type ApplyPatchToolInput,
  type ApplyPatchToolOptions,
  type ParsedApplyPatch,
  type PatchLine,
  type PatchLineKind,
  type UpdateHunk,
} from "./apply-patch.ts";
export {
  type BashOperations,
  type BashSpawnContext,
  type BashSpawnHook,
  type BashToolDetails,
  type BashToolInput,
  type BashToolOptions,
  type BashRenderState,
  createBashTool,
  createBashToolDefinition,
  createBashToolRenderer,
  createLocalBashOperations,
} from "./bash.ts";
export {
  createEditTool,
  createEditToolDefinition,
  createEditToolRenderer,
  type EditOperations,
  type EditToolDetails,
  type EditToolInput,
  type EditToolOptions,
} from "./edit.ts";
export {
  canonicalizeMutationPath,
  withFileMutationQueue,
  withFileMutationQueues,
} from "./file-mutation-queue.ts";
export {
  applyHashlineEdit,
  createHashlineTool,
  createHashlineToolDefinition,
  createHashlineToolRenderer,
  HashlineEditError,
  lineHash,
  listHashlineAnchors,
  transformHashlineEdit,
  type HashlineEditDetails,
  type HashlineMutationInput,
  type HashlineMutationOperation,
  type HashlineResult,
  type HashlineToolInput,
  type HashlineToolOperations,
  type HashlineToolOptions,
  type HashlineTransformResult,
} from "./hashline.ts";
export {
  applyPatchTransaction,
  type AddPatchMutation,
  type DeletePatchMutation,
  type ModelToolPolicy,
  type ModelToolPolicyInput,
  type PatchModel,
  type PatchMutation,
  PatchTransactionError,
  type PatchTransactionChange,
  type PatchTransactionFs,
  type PatchTransactionOptions,
  reconcileModelToolPolicy,
  type UpdatePatchMutation,
  type WritePatchMutation,
} from "./patch-transaction.ts";
export {
  createFindTool,
  createFindToolDefinition,
  createFindToolRenderer,
  type FindOperations,
  type FindToolDetails,
  type FindToolInput,
  type FindToolOptions,
} from "./find.ts";
export {
  createGrepTool,
  createGrepToolDefinition,
  createGrepToolRenderer,
  type GrepOperations,
  type GrepToolDetails,
  type GrepToolInput,
  type GrepToolOptions,
} from "./grep.ts";
export {
  createLsTool,
  createLsToolDefinition,
  createLsToolRenderer,
  type LsOperations,
  type LsToolDetails,
  type LsToolInput,
  type LsToolOptions,
} from "./ls.ts";
export {
  createReadTool,
  createReadToolDefinition,
  createReadToolRenderer,
  type ReadOperations,
  type ReadToolDetails,
  type ReadToolInput,
  type ReadToolOptions,
} from "./read.ts";
export {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  type TruncationOptions,
  type TruncationResult,
  truncateHead,
  truncateLine,
  truncateTail,
} from "./truncate.ts";
export {
  createWriteTool,
  createWriteToolDefinition,
  createWriteToolRenderer,
  type WriteOperations,
  type WriteToolInput,
  type WriteToolOptions,
} from "./write.ts";
export { applyWorkingIntent, type WorkingIndicatorMode } from "./tool-definition-wrapper.ts";

export type Tool =
  | ReturnType<typeof createReadTool>
  | ReturnType<typeof createBashTool>
  | ReturnType<typeof createEditTool>
  | ReturnType<typeof createWriteTool>
  | ReturnType<typeof createGrepTool>
  | ReturnType<typeof createFindTool>
  | ReturnType<typeof createLsTool>;
export type ToolDef =
  | ReturnType<typeof createReadToolDefinition>
  | ReturnType<typeof createBashToolDefinition>
  | ReturnType<typeof createEditToolDefinition>
  | ReturnType<typeof createWriteToolDefinition>
  | ReturnType<typeof createGrepToolDefinition>
  | ReturnType<typeof createFindToolDefinition>
  | ReturnType<typeof createLsToolDefinition>;
export type ToolName = "read" | "bash" | "edit" | "write" | "grep" | "find" | "ls";

export interface ToolsOptions {
  read?: ReadToolOptions;
  bash?: BashToolOptions;
  write?: WriteToolOptions;
  edit?: EditToolOptions;
  grep?: GrepToolOptions;
  find?: FindToolOptions;
  ls?: LsToolOptions;
}

export function createAllToolDefinitions(
  cwd: string,
  options?: ToolsOptions,
): Record<ToolName, ToolDef> {
  return {
    read: withBuiltInToolCard(createReadToolDefinition(cwd, options?.read), cwd),
    bash: withBuiltInToolCard(createBashToolDefinition(cwd, options?.bash), cwd),
    edit: createEditToolDefinition(cwd, options?.edit),
    write: withBuiltInToolCard(createWriteToolDefinition(cwd, options?.write), cwd),
    grep: withBuiltInToolCard(createGrepToolDefinition(cwd, options?.grep), cwd),
    find: withBuiltInToolCard(createFindToolDefinition(cwd, options?.find), cwd),
    ls: withBuiltInToolCard(createLsToolDefinition(cwd, options?.ls), cwd),
  };
}

/** Unframed built-in renderers used only to fill missing custom renderer slots. */
export function createBuiltInRendererDefinitions(cwd: string): Record<ToolName, ToolDef> {
  return {
    read: createReadToolDefinition(cwd),
    bash: createBashToolDefinition(cwd),
    edit: createEditToolDefinition(cwd),
    write: createWriteToolDefinition(cwd),
    grep: createGrepToolDefinition(cwd),
    find: createFindToolDefinition(cwd),
    ls: createLsToolDefinition(cwd),
  };
}

export function createCodingTools(cwd: string, options?: ToolsOptions): Tool[] {
  return [
    createReadTool(cwd, options?.read),
    createBashTool(cwd, options?.bash),
    createEditTool(cwd, options?.edit),
    createWriteTool(cwd, options?.write),
  ];
}

export function createReadOnlyTools(cwd: string, options?: ToolsOptions): Tool[] {
  return [
    createReadTool(cwd, options?.read),
    createGrepTool(cwd, options?.grep),
    createFindTool(cwd, options?.find),
    createLsTool(cwd, options?.ls),
  ];
}
