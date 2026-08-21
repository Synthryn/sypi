import {
  MAX_DIMENSION,
  array,
  document,
  enumeration,
  integer,
  literal,
  nullable,
  object,
  reference,
  string,
} from "./schema-builders.ts";
import { COMMON_DEFINITIONS } from "./schema-shared.ts";
import type { JsonSchemaDocument, JsonSchemaNode } from "./schema-types.ts";

const FRAME_CELL: JsonSchemaNode = {
  oneOf: [
    object({
      kind: literal("empty"),
      styleId: reference("Uint64"),
      linkId: nullable(reference("Uint64")),
    }),
    object({ kind: literal("head"), spanId: reference("Uint64") }),
    object({
      kind: literal("continuation"),
      spanId: reference("Uint64"),
      headOffset: integer(1, MAX_DIMENSION),
    }),
  ],
};

export const CELL_FRAME_SCHEMA: JsonSchemaDocument = document(
  "CellFrame",
  "SyTUI complete cell frame contract",
  "CellFrame",
  {
    ...COMMON_DEFINITIONS,
    CellFrameIdentity: object({ contractId: literal("CellFrame"), revision: literal("0.2") }),
    CellStyle: object({
      id: reference("Uint64"),
      foreground: reference("Identifier"),
      background: reference("Identifier"),
      attributes: array(enumeration("bold", "dim", "inverse", "italic", "underline"), {
        maxItems: 5,
        uniqueItems: true,
      }),
    }),
    CellLink: object({ id: reference("Uint64"), uri: string({ minLength: 1, maxLength: 16_384 }) }),
    OwnerSpan: object({
      id: reference("Uint64"),
      row: integer(0, MAX_DIMENSION),
      startColumn: integer(0, MAX_DIMENSION),
      width: integer(1, MAX_DIMENSION),
      text: string({ minLength: 1 }),
      styleId: reference("Uint64"),
      linkId: nullable(reference("Uint64")),
      semanticOwner: reference("Uint64"),
      hitOwner: nullable(reference("Uint64")),
      sourceStart: nullable(integer()),
      sourceEnd: nullable(integer()),
    }),
    FrameCell: FRAME_CELL,
    CursorIntent: object({
      column: integer(0, MAX_DIMENSION),
      row: integer(0, MAX_DIMENSION),
      visible: { type: "boolean" },
      shape: enumeration("bar", "block", "underline"),
    }),
    CellFrame: object({
      spec: reference("CellFrameIdentity"),
      frameId: reference("Uint64"),
      sceneRevision: reference("Uint64"),
      columns: integer(0, MAX_DIMENSION),
      rows: integer(0, MAX_DIMENSION),
      unicodeProfileHash: reference("Sha256"),
      themeProfileHash: reference("Sha256"),
      cursor: nullable(reference("CursorIntent")),
      styles: array(reference("CellStyle")),
      links: array(reference("CellLink")),
      spans: array(reference("OwnerSpan")),
      cells: array(reference("FrameCell")),
      frameHash: reference("Sha256"),
    }),
  },
);
