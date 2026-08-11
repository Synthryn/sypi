import { type Static, Type } from "typebox";
import type { Edit } from "./edit-diff.ts";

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

export const editSchema = Type.Union([replaceEditInputSchema, patchEditInputSchema], {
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

export function prepareEditArguments(input: unknown): EditToolInput {
  if (!input || typeof input !== "object") {
    return input as EditToolInput;
  }

  let args = input as Record<string, unknown>;

  // Some models (Opus 4.6, GLM-5.1) send edits as a JSON string instead of an array
  if (typeof args["edits"] === "string") {
    try {
      const parsed = JSON.parse(args["edits"]);
      if (Array.isArray(parsed)) args = { ...args, edits: parsed };
    } catch {} // not JSON: left as sent, so schema validation is what reports it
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

export function validateEditInput(input: EditToolInput): { path: string; edits: Edit[] } {
  if (input.kind !== "replace" || typeof input.path !== "string" || input.path === "") {
    throw new Error("Edit tool input is invalid. path must be a non-empty string.");
  }
  if (!Array.isArray(input.edits) || input.edits.length === 0) {
    throw new Error("Edit tool input is invalid. edits must contain at least one replacement.");
  }
  return { path: input.path, edits: input.edits };
}

export function patchInput(input: EditToolInput): string | undefined {
  return input.kind === "patch" && input.patch !== "" ? input.patch : undefined;
}
