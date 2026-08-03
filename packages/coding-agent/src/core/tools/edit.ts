import type { AgentTool } from "@synthryn/sypi-agent-core";
import { Box, Container, Spacer, Text } from "@synthryn/sypi-tui";
import { constants } from "fs";
import { access as fsAccess, readFile as fsReadFile, writeFile as fsWriteFile } from "fs/promises";
import { type Static, Type } from "typebox";
import { renderDiff } from "../../modes/interactive/components/diff.ts";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { ToolDefinition, ToolRenderer } from "../extensions/types.ts";
import type { AuthorizeProjectWriteOptions } from "../project-write-authority.ts";
import {
  applyEditsToNormalizedContent,
  computeEditsDiff,
  detectLineEnding,
  type Edit,
  type EditDiffError,
  type EditDiffResult,
  generateDiffString,
  generateUnifiedPatch,
  normalizeToLF,
  restoreLineEndings,
  stripBom,
} from "./edit-diff.ts";
import {
  applyPatchTransaction,
  PatchTransactionError,
  type PatchTransactionFs,
  type PatchTransactionOptions,
} from "./patch-transaction.ts";
import { applyParsedPatch, parseApplyPatch, type AppliedPatchChange } from "./apply-patch.ts";
import { resolveToCwd } from "./path-utils.ts";
import { renderToolPath, str } from "./render-utils.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

type EditPreview = EditDiffResult | EditDiffError;

type EditRenderState = {
  callComponent?: EditCallRenderComponent;
};

const replaceEditSchema = Type.Object(
  {
    oldText: Type.String({
      description:
        "Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call.",
    }),
    newText: Type.String({ description: "Replacement text for this targeted edit." }),
  },
  {},
);

const replaceEditInputSchema = Type.Object(
  {
    kind: Type.Literal("replace", { description: "Replace exact text in one existing file." }),
    path: Type.String({
      minLength: 1,
      description: "Path to the existing file to edit (relative or absolute)",
    }),
    edits: Type.Array(replaceEditSchema, {
      minItems: 1,
      description:
        "One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.",
    }),
  },
  { additionalProperties: false },
);

const patchEditInputSchema = Type.Object(
  {
    kind: Type.Literal("patch", {
      description: "Apply one atomic patch across one or more files.",
    }),
    patch: Type.String({
      minLength: 1,
      description:
        "An atomic patch envelope with Add File, Update File, or Delete File sections. Add File is the supported path for creating a new file.",
    }),
  },
  { additionalProperties: false },
);

const editSchema = Type.Union([replaceEditInputSchema, patchEditInputSchema], {
  description:
    "Choose kind replace for exact edits to one existing file or kind patch for atomic add, update, and delete operations across files.",
});

export type EditToolInput = Static<typeof editSchema>;
type LegacyEditToolInput = {
  kind?: unknown;
  path?: unknown;
  edits?: unknown;
  patch?: unknown;
  oldText?: unknown;
  newText?: unknown;
};

export interface EditToolDetails {
  /** Display-oriented diff of the changes made */
  diff?: string;
  /** Standard unified patch of the changes made */
  patch?: string;
  /** Line number of the first change in the new file (for editor navigation) */
  firstChangedLine?: number;
  /** Atomic multi-file mutations when the `patch` input form was used. */
  changes?: readonly AppliedPatchChange[];
}

/**
 * Pluggable operations for the edit tool.
 * Override these to delegate file editing to remote systems (for example SSH).
 */
export interface EditOperations {
  /** Read file contents as a Buffer */
  readFile: (absolutePath: string) => Promise<Buffer>;
  /** Write content to a file */
  writeFile: (absolutePath: string, content: string) => Promise<void>;
  /** Check if file is readable and writable (throw if not) */
  access: (absolutePath: string) => Promise<void>;
}

const defaultEditOperations: EditOperations = {
  readFile: (path) => fsReadFile(path),
  writeFile: (path, content) => fsWriteFile(path, content, "utf-8"),
  access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
};

export interface EditToolOptions {
  /** Custom operations for file editing. Default: local filesystem */
  operations?: EditOperations;
  /** Optional project-write authority applied inside the edit transaction */
  projectWrite?: AuthorizeProjectWriteOptions;
  /** Injected transaction filesystem for atomic patch-mode tests or remote hosts. */
  patchFs?: PatchTransactionFs;
}

function editAccessError(path: string, error: unknown): Error {
  const message =
    error instanceof Error && "code" in error ? `Error code: ${String(error.code)}` : String(error);
  return new Error(`Could not edit file: ${path}. ${message}.`, { cause: error });
}

function createEditTransactionFs(operations: EditOperations, path: string): PatchTransactionFs {
  return {
    async exists(absolutePath) {
      try {
        await operations.access(absolutePath);
        return true;
      } catch (error: unknown) {
        throw editAccessError(path, error);
      }
    },
    read: async (absolutePath) => (await operations.readFile(absolutePath)).toString("utf-8"),
    write: (absolutePath, content) => operations.writeFile(absolutePath, content),
    remove: async () => {
      throw new Error("Edit transaction cannot remove files");
    },
  };
}

function createPatchTransactionOptions(
  cwd: string,
  options: EditToolOptions | undefined,
  operations: EditOperations,
  path: string,
  signal: AbortSignal | undefined,
): PatchTransactionOptions {
  const transactionOptions: PatchTransactionOptions = { cwd };
  if (options?.operations) transactionOptions.fs = createEditTransactionFs(operations, path);
  if (options?.projectWrite !== undefined) transactionOptions.projectWrite = options.projectWrite;
  if (signal !== undefined) transactionOptions.signal = signal;
  return transactionOptions;
}

function prepareEditArguments(input: unknown): EditToolInput {
  if (!input || typeof input !== "object") {
    return input as EditToolInput;
  }

  let args = input as Record<string, unknown>;

  // Some models (Opus 4.6, GLM-5.1) send edits as a JSON string instead of an array
  if (typeof args["edits"] === "string") {
    try {
      const parsed = JSON.parse(args["edits"]);
      if (Array.isArray(parsed)) args = { ...args, edits: parsed };
    } catch {}
  }

  const legacy = args as LegacyEditToolInput;
  if (typeof legacy.oldText === "string" && typeof legacy.newText === "string") {
    const edits = Array.isArray(legacy.edits) ? [...legacy.edits] : [];
    edits.push({ oldText: legacy.oldText, newText: legacy.newText });
    const { oldText: _oldText, newText: _newText, ...rest } = legacy;
    args = { ...rest, edits };
  }

  if (args["kind"] === undefined) {
    return {
      kind: typeof args["patch"] === "string" ? "patch" : "replace",
      ...args,
    } as EditToolInput;
  }

  return args as EditToolInput;
}

function validateEditInput(input: EditToolInput): { path: string; edits: Edit[] } {
  if (input.kind !== "replace" || typeof input.path !== "string" || input.path === "") {
    throw new Error("Edit tool input is invalid. path must be a non-empty string.");
  }
  if (!Array.isArray(input.edits) || input.edits.length === 0) {
    throw new Error("Edit tool input is invalid. edits must contain at least one replacement.");
  }
  return { path: input.path, edits: input.edits };
}

function patchInput(input: EditToolInput): string | undefined {
  return input.kind === "patch" && input.patch !== "" ? input.patch : undefined;
}

type RenderableEditArgs = {
  kind?: "replace" | "patch";
  path?: string;
  file_path?: string;
  edits?: Edit[];
  oldText?: string;
  newText?: string;
  patch?: string;
};

type EditToolResultLike = {
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
  details?: EditToolDetails;
};

type EditCallRenderComponent = Box & {
  preview?: EditPreview;
  previewArgsKey?: string;
  previewPending?: boolean;
  settledError?: boolean;
};

function createEditCallRenderComponent(): EditCallRenderComponent {
  return Object.assign(new Box(1, 1, (text: string) => text), {
    previewPending: false,
    settledError: false,
  });
}

function getEditCallRenderComponent(
  state: EditRenderState,
  lastComponent: unknown,
): EditCallRenderComponent {
  if (lastComponent instanceof Box) {
    const component = lastComponent as EditCallRenderComponent;
    state.callComponent = component;
    return component;
  }
  if (state.callComponent) {
    return state.callComponent;
  }
  const component = createEditCallRenderComponent();
  state.callComponent = component;
  return component;
}

function getRenderablePreviewInput(
  args: RenderableEditArgs | undefined,
): { path: string; edits: Edit[] } | null {
  if (!args) {
    return null;
  }

  const path =
    typeof args.path === "string"
      ? args.path
      : typeof args.file_path === "string"
        ? args.file_path
        : null;
  if (!path) {
    return null;
  }

  if (
    Array.isArray(args.edits) &&
    args.edits.length > 0 &&
    args.edits.every(
      (edit) => typeof edit?.oldText === "string" && typeof edit?.newText === "string",
    )
  ) {
    return { path, edits: args.edits };
  }

  if (typeof args.oldText === "string" && typeof args.newText === "string") {
    return { path, edits: [{ oldText: args.oldText, newText: args.newText }] };
  }

  return null;
}

function formatEditCall(args: RenderableEditArgs | undefined, theme: Theme, cwd: string): string {
  if (args?.kind === "patch" && typeof args.patch === "string" && args.patch !== "") {
    return `${theme.fg("toolTitle", theme.bold("edit"))} ${theme.fg("accent", "patch")}`;
  }
  const pathDisplay = renderToolPath(str(args?.file_path ?? args?.path), theme, cwd);
  return `${theme.fg("toolTitle", theme.bold("edit"))} ${pathDisplay}`;
}

function formatEditResult(
  args: RenderableEditArgs | undefined,
  preview: EditPreview | undefined,
  result: EditToolResultLike,
  theme: Theme,
  isError: boolean,
): string | undefined {
  const rawPath = str(args?.file_path ?? args?.path);
  const previewDiff = preview && !("error" in preview) ? preview.diff : undefined;
  const previewError = preview && "error" in preview ? preview.error : undefined;
  if (isError) {
    const errorText = result.content
      .filter((c) => c.type === "text")
      .map((c) => c.text || "")
      .join("\n");
    if (!errorText || errorText === previewError) {
      return undefined;
    }
    return theme.fg("error", errorText);
  }

  const resultDiff = result.details?.diff;
  if (resultDiff && resultDiff !== previewDiff) {
    return rawPath === undefined || rawPath === null
      ? renderDiff(resultDiff)
      : renderDiff(resultDiff, { filePath: rawPath });
  }
  const changes = result.details?.changes;
  if (changes !== undefined && changes.length > 0) {
    const count = changes.length;
    return [
      theme.fg("success", `applied ${count} ${count === 1 ? "change" : "changes"}`),
      ...changes.map((change) => theme.fg("toolOutput", `${change.op} ${change.path}`)),
    ].join("\n");
  }

  return undefined;
}

function getEditHeaderBg(
  preview: EditPreview | undefined,
  settledError: boolean | undefined,
  theme: Theme,
): (text: string) => string {
  if (preview) {
    if ("error" in preview) {
      return (text: string) => theme.bg("toolErrorBg", text);
    }
    return (text: string) => theme.bg("toolSuccessBg", text);
  }
  if (settledError) {
    return (text: string) => theme.bg("toolErrorBg", text);
  }
  return (text: string) => theme.bg("toolPendingBg", text);
}

function buildEditCallComponent(
  component: EditCallRenderComponent,
  args: RenderableEditArgs | undefined,
  theme: Theme,
  cwd: string,
): EditCallRenderComponent {
  component.setBgFn(getEditHeaderBg(component.preview, component.settledError, theme));
  component.clear();
  component.addChild(new Text(formatEditCall(args, theme, cwd), 0, 0));

  if (!component.preview) {
    return component;
  }

  const body =
    "error" in component.preview
      ? theme.fg("error", component.preview.error)
      : renderDiff(component.preview.diff);
  component.addChild(new Spacer(1));
  component.addChild(new Text(body, 0, 0));
  return component;
}

function setEditPreview(
  component: EditCallRenderComponent,
  preview: EditPreview,
  argsKey: string | undefined,
): boolean {
  const current = component.preview;
  const changed =
    current === undefined ||
    ("error" in current && "error" in preview
      ? current.error !== preview.error
      : "error" in current !== "error" in preview) ||
    (!("error" in current) &&
      !("error" in preview) &&
      (current.diff !== preview.diff || current.firstChangedLine !== preview.firstChangedLine));
  component.preview = preview;
  if (argsKey === undefined) {
    delete component.previewArgsKey;
  } else {
    component.previewArgsKey = argsKey;
  }
  component.previewPending = false;
  return changed;
}

/** Reusable edit presentation, independent of transactional mutation execution. */
export function createEditToolRenderer(): ToolRenderer<
  typeof editSchema,
  EditToolDetails | undefined,
  EditRenderState
> {
  return {
    renderShell: "self",
    renderCall(args, theme, context) {
      const component = getEditCallRenderComponent(context.state, context.lastComponent);
      const previewInput = getRenderablePreviewInput(args as RenderableEditArgs | undefined);
      const argsKey = previewInput
        ? JSON.stringify({ path: previewInput.path, edits: previewInput.edits })
        : undefined;

      if (component.previewArgsKey !== argsKey) {
        delete component.preview;
        if (argsKey === undefined) {
          delete component.previewArgsKey;
        } else {
          component.previewArgsKey = argsKey;
        }
        component.previewPending = false;
        component.settledError = false;
      }

      if (context.argsComplete && previewInput && !component.preview && !component.previewPending) {
        component.previewPending = true;
        const requestKey = argsKey;
        void computeEditsDiff(previewInput.path, previewInput.edits, context.cwd).then(
          (preview) => {
            if (component.previewArgsKey === requestKey) {
              setEditPreview(component, preview, requestKey);
              context.invalidate();
            }
            return undefined;
          },
        );
      }

      return buildEditCallComponent(component, args, theme, context.cwd);
    },
    renderResult(result, _options, theme, context) {
      const callComponent = context.state.callComponent;
      const previewInput = getRenderablePreviewInput(
        context.args as RenderableEditArgs | undefined,
      );
      const argsKey = previewInput
        ? JSON.stringify({ path: previewInput.path, edits: previewInput.edits })
        : undefined;
      const typedResult = result as EditToolResultLike;
      const resultDiff = !context.isError ? typedResult.details?.diff : undefined;
      let changed = false;
      if (callComponent) {
        if (typeof resultDiff === "string") {
          changed =
            setEditPreview(
              callComponent,
              { diff: resultDiff, firstChangedLine: typedResult.details?.firstChangedLine },
              argsKey,
            ) || changed;
        }
        if (callComponent.settledError !== context.isError) {
          callComponent.settledError = context.isError;
          changed = true;
        }
        if (changed) {
          buildEditCallComponent(
            callComponent,
            context.args as RenderableEditArgs | undefined,
            theme,
            context.cwd,
          );
        }
      }

      const output = formatEditResult(
        context.args,
        callComponent?.preview,
        typedResult,
        theme,
        context.isError,
      );
      const component = (context.lastComponent as Container | undefined) ?? new Container();
      component.clear();
      if (!output) {
        return component;
      }
      component.addChild(new Spacer(1));
      component.addChild(new Text(output, 1, 0));
      return component;
    },
  };
}

export function createEditToolDefinition(
  cwd: string,
  options?: EditToolOptions,
): ToolDefinition<typeof editSchema, EditToolDetails | undefined, EditRenderState> {
  const ops = options?.operations ?? defaultEditOperations;
  return {
    name: "edit",
    label: "edit",
    description:
      "Edit files through a discriminated kind. Use replace for exact changes to one existing file. Use patch for atomic Add File, Update File, or Delete File sections across one or more files; Add File creates new files.",
    promptSnippet: "Make precise replacements or one atomic multi-file patch",
    promptGuidelines: [
      "Use kind replace for precise changes (edits[].oldText must match exactly)",
      "When changing multiple separate locations in one file, use one edit call with multiple entries in edits[] instead of multiple edit calls",
      "Each edits[].oldText is matched against the original file, not after earlier edits are applied. Do not emit overlapping or nested edits. Merge nearby changes into one edit.",
      "Keep edits[].oldText as small as possible while still being unique in the file. Do not pad with large unchanged regions.",
      "Use kind patch for coordinated add, update, or delete operations across files. Create a new file with an Add File section.",
    ],
    parameters: editSchema,
    prepareArguments: prepareEditArguments,
    ...createEditToolRenderer(),
    async execute(_toolCallId, input: EditToolInput, signal?: AbortSignal, _onUpdate?, _ctx?) {
      const patch = patchInput(input);
      if (patch !== undefined) {
        try {
          const changes = await applyParsedPatch(parseApplyPatch(patch), {
            cwd,
            ...(options?.projectWrite === undefined ? {} : { projectWrite: options.projectWrite }),
            ...(options?.patchFs === undefined ? {} : { fs: options.patchFs }),
            ...(signal === undefined ? {} : { signal }),
          });
          return {
            content: [
              {
                type: "text",
                text: `applied ${changes.length} change(s)\n${changes.map((change) => `${change.op} ${change.path}`).join("\n")}`,
              },
            ],
            details: { changes },
          };
        } catch (error) {
          return {
            content: [
              { type: "text", text: error instanceof Error ? error.message : String(error) },
            ],
            details: undefined,
            isError: true,
          };
        }
      }
      const { path, edits } = validateEditInput(input);
      const absolutePath = resolveToCwd(path, cwd);
      if (signal?.aborted) throw new Error("Operation aborted");
      try {
        await ops.access(absolutePath);
      } catch (error: unknown) {
        if (signal?.aborted) throw new Error("Operation aborted", { cause: error });
        throw editAccessError(path, error);
      }
      if (signal?.aborted) throw new Error("Operation aborted");

      let details: EditToolDetails | undefined;
      try {
        await applyPatchTransaction(
          [
            {
              type: "update",
              path,
              update(rawContent) {
                const { bom, text: content } = stripBom(rawContent);
                const originalEnding = detectLineEnding(content);
                const normalizedContent = normalizeToLF(content);
                const { baseContent, newContent } = applyEditsToNormalizedContent(
                  normalizedContent,
                  edits,
                  path,
                );
                const diffResult = generateDiffString(baseContent, newContent);
                const nextDetails: EditToolDetails = {
                  diff: diffResult.diff,
                  patch: generateUnifiedPatch(path, baseContent, newContent),
                };
                if (diffResult.firstChangedLine !== undefined) {
                  nextDetails.firstChangedLine = diffResult.firstChangedLine;
                }
                details = nextDetails;
                return bom + restoreLineEndings(newContent, originalEnding);
              },
            },
          ],
          createPatchTransactionOptions(cwd, options, ops, path, signal),
        );
      } catch (error) {
        if (
          error instanceof PatchTransactionError &&
          error.message === "Patch transaction aborted"
        ) {
          throw new Error("Operation aborted", { cause: error });
        }
        throw error;
      }
      if (!details) throw new Error("Edit transaction completed without details");

      return {
        content: [
          {
            type: "text",
            text: `Successfully replaced ${edits.length} block(s) in ${path}.`,
          },
        ],
        details,
      };
    },
  };
}

export function createEditTool(
  cwd: string,
  options?: EditToolOptions,
): AgentTool<typeof editSchema> {
  return wrapToolDefinition(createEditToolDefinition(cwd, options));
}
