/**
 * The bench's tool contract: the `ast_edit` surface as shipped by the
 * sypi-ast-edit extension. Recorded solutions and the model-facing custom tool
 * both validate against this copy rather than a paraphrase, so a drift in the
 * shipped parameters fails the gate instead of quietly changing what the
 * benchmark measures.
 *
 * The shape mirrors the parameters object the extension registers
 * (`packages/extensions/optional/sypi-ast-edit/index.js`); it is built here
 * rather than imported because the extension does not export its schema.
 */
import { type Static, Type } from "typebox";

export type AstEditOp = "search" | "preview" | "apply";

export const AST_EDIT_OPS = ["search", "preview", "apply"] as const;

export const AST_EDIT_PARAMETERS = Type.Object(
  {
    op: Type.Union([Type.Literal("search"), Type.Literal("preview"), Type.Literal("apply")]),
    pattern: Type.String({ description: "ast-grep structural pattern" }),
    rewrite: Type.Optional(Type.String({ description: "replacement pattern for preview/apply" })),
    lang: Type.Optional(Type.String({ description: "language for pattern" })),
    paths: Type.Optional(Type.Array(Type.String({ description: "file or directory" }))),
    globs: Type.Optional(Type.Array(Type.String({ description: "ast-grep glob" }))),
  },
  { additionalProperties: false },
);

export type AstEditParams = Static<typeof AST_EDIT_PARAMETERS>;

/** One recorded solution: one or more ast_edit calls, applied in order. */
export const AST_EDIT_SOLUTION = Type.Object(
  {
    solution: Type.Array(AST_EDIT_PARAMETERS, { minItems: 1 }),
  },
  { additionalProperties: false },
);
