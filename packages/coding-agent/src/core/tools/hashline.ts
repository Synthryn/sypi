import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { AgentTool } from "@synthryn/sypi-agent-core";
import { Type, type Static } from "typebox";
import type { ExtensionContext, ToolDefinition, ToolRenderer } from "../extensions/types.ts";
import type { AuthorizeProjectWriteOptions } from "../project-write-authority.ts";
import { bindTheme, card, span, toolCardExpandHint, tuiComponent } from "../tui/index.ts";
import type * as patchTransaction from "./patch-transaction.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

import {
  applyHashlineEdit,
  listHashlineAnchors,
  type HashlineEditDetails,
  type HashlineMutationInput,
} from "./hashline-transform.ts";

export {
  HashlineEditError,
  applyHashlineEdit,
  lineHash,
  listHashlineAnchors,
  transformHashlineEdit,
} from "./hashline-transform.ts";
export type {
  HashlineEditDetails,
  HashlineMutationInput,
  HashlineMutationOperation,
  HashlineResult,
  HashlineTransformResult,
} from "./hashline-transform.ts";

const hashlineSchema = Type.Object({
  op: Type.Union(
    [
      Type.Literal("anchors"),
      Type.Literal("replace"),
      Type.Literal("insert"),
      Type.Literal("delete"),
    ],
    { description: "anchors: list line anchors · replace/insert/delete: apply an edit" },
  ),
  path: Type.String({ description: "File path (absolute or relative to cwd)" }),
  anchor: Type.Optional(
    Type.String({
      description:
        "Target line: its 8-hex anchor hash or the exact line text. " +
        'insert also accepts "@start" / "@end".',
    }),
  ),
  endAnchor: Type.Optional(
    Type.String({ description: "End of a multi-line region (replace/delete), inclusive" }),
  ),
  text: Type.Optional(Type.String({ description: "New content (replace/insert)" })),
  occurrence: Type.Optional(
    Type.Number({ description: "1-based pick when the anchor matches several lines" }),
  ),
});

export type HashlineToolInput = Static<typeof hashlineSchema>;

export interface HashlineToolOperations {
  readonly readFile: (path: string) => Promise<string>;
}

const defaultHashlineOperations: HashlineToolOperations = {
  readFile: (path) => readFile(path, "utf8"),
};

export interface HashlineToolOptions {
  readonly operations?: HashlineToolOperations;
  /** Optional host boundary for callers that need project-contained writes. */
  readonly projectWrite?: AuthorizeProjectWriteOptions;
  readonly fs?: patchTransaction.PatchTransactionFs;
}

function contextProjectWrite(context: ExtensionContext): AuthorizeProjectWriteOptions {
  return {
    authority: {
      resolveTrust: () => ({
        projectRoot: context.cwd,
        projectTrusted: context.isProjectTrusted(),
      }),
      authorize: (request) =>
        request.projectTrusted
          ? { outcome: "allow" }
          : {
              outcome: "reject",
              reason: "hashline: edit requires a trusted project - trust it, then retry",
            },
    },
  };
}

function hashlinePath(path: string, context: ExtensionContext): string {
  return isAbsolute(path) ? path : join(context.cwd, path);
}

function hashlineFailure(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    details: undefined,
    isError: true as const,
  };
}

function resultText(result: {
  readonly content: readonly { readonly type: string; readonly text?: string }[];
}): string {
  return result.content
    .filter((content) => content.type === "text" && typeof content.text === "string")
    .map((content) => content.text)
    .join("\n");
}

function hashlineCard(
  status: string,
  body: readonly string[],
  theme: Parameters<NonNullable<ToolDefinition["renderCall"]>>[1],
  hint?: string,
) {
  const boundTheme = bindTheme(theme);
  return tuiComponent({
    render: card({
      title: span("toolTitle", boundTheme.bold("edit")),
      status: span(status === "error" ? "error" : "muted", status),
      body,
      ...(hint === undefined ? {} : { hint }),
      theme: boundTheme,
    }),
  });
}

/** Reusable hashline presentation, independent of filesystem execution. */
export function createHashlineToolRenderer(): ToolRenderer<
  typeof hashlineSchema,
  HashlineEditDetails | undefined
> {
  return {
    renderShell: "self",
    renderCall(args, theme) {
      return hashlineCard("pending", [args.path], theme);
    },
    renderResult(result, _options, theme, context) {
      const text = resultText(result);
      const lines = text === "" ? [context.isError ? "edit failed" : "done"] : text.split("\n");
      const body = context.expanded ? lines : lines.slice(0, 1);
      return hashlineCard(
        context.isError ? "error" : "done",
        body,
        theme,
        !context.expanded && lines.length > body.length ? toolCardExpandHint() : undefined,
      );
    },
  };
}

export function createHashlineToolDefinition(
  options: HashlineToolOptions = {},
): ToolDefinition<typeof hashlineSchema, HashlineEditDetails | undefined> {
  const operations = options.operations ?? defaultHashlineOperations;
  return {
    name: "edit",
    label: "Hashline Edit",
    description:
      "Edit files via content-hash line anchors. op:anchors lists `hash L# text` for a file; " +
      "op:replace/insert/delete apply edits addressed by anchor hash or exact line text. " +
      "Edits return fresh anchors for the touched region — no re-read needed.",
    parameters: hashlineSchema,
    ...createHashlineToolRenderer(),
    async execute(_toolCallId, input, signal, _onUpdate, context) {
      const path = hashlinePath(input.path, context);
      if (input.op === "anchors") {
        try {
          const result = listHashlineAnchors(await operations.readFile(path), path);
          return { content: [{ type: "text", text: result.text }], details: result.details };
        } catch {
          return hashlineFailure(`cannot read ${path}`);
        }
      }

      try {
        const mutation: HashlineMutationInput = {
          op: input.op,
          path,
          ...(input.anchor === undefined ? {} : { anchor: input.anchor }),
          ...(input.endAnchor === undefined ? {} : { endAnchor: input.endAnchor }),
          ...(input.text === undefined ? {} : { text: input.text }),
          ...(input.occurrence === undefined ? {} : { occurrence: input.occurrence }),
        };
        const result = await applyHashlineEdit(mutation, {
          cwd: context.cwd,
          projectWrite: options.projectWrite ?? contextProjectWrite(context),
          ...(options.fs === undefined ? {} : { fs: options.fs }),
          ...(signal === undefined ? {} : { signal }),
        });
        return { content: [{ type: "text", text: result.text }], details: result.details };
      } catch (error) {
        return hashlineFailure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export function createHashlineTool(
  options: HashlineToolOptions = {},
): AgentTool<typeof hashlineSchema, HashlineEditDetails | undefined> {
  return wrapToolDefinition(createHashlineToolDefinition(options));
}
