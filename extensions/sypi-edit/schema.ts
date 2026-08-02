/**
 * The one model-facing edit schema: a Typebox discriminated union on `kind`.
 * Members carry disjoint required fields, so a mis-picked kind fails validation
 * before anything reaches disk. The single overlap - `create` and `rewrite`
 * both take `path` + `content` - is settled by whether the file exists, in
 * code, never by the model (see routing.ts).
 */
import { type Static, Type } from "typebox";
import { type AstLanguage, AST_LANGUAGES } from "./ast-scope.ts";

const PATH = Type.String({ description: "file path, absolute or cwd-relative" });

const ANCHOR = Type.String({ description: "the line: its 8-hex anchor hash or its exact text" });

const TEXT = Type.String({ description: "replacement lines" });

const OCCURRENCE = Type.Optional(
  Type.Number({ description: "1-based pick when several lines match" }),
);

/**
 * Whole-file kinds address no line, so no anchor proves the file is unchanged.
 * The sha from a previous edit receipt closes that gap when the caller has one.
 */
const EXPECT_SHA = Type.Optional(
  Type.String({ description: "sha from an earlier edit receipt; refuses if the file moved on" }),
);

const CONTENT = Type.String({ description: "the whole file" });

const CREATE = Type.Object(
  {
    kind: Type.Literal("create", { description: "write a file that does not exist yet" }),
    path: PATH,
    content: CONTENT,
  },
  { additionalProperties: false },
);

const REWRITE = Type.Object(
  {
    kind: Type.Literal("rewrite", { description: "replace the whole contents of a file" }),
    path: PATH,
    content: CONTENT,
    expectSha: EXPECT_SHA,
  },
  { additionalProperties: false },
);

const DELETE_FILE = Type.Object(
  {
    kind: Type.Literal("deleteFile", { description: "remove a file from disk" }),
    path: PATH,
    expectSha: EXPECT_SHA,
  },
  { additionalProperties: false },
);

const ANCHOR_EDIT = Type.Object(
  {
    kind: Type.Literal("anchor", { description: "replace one existing line" }),
    path: PATH,
    anchor: ANCHOR,
    text: TEXT,
    occurrence: OCCURRENCE,
  },
  { additionalProperties: false },
);

const RANGE = Type.Object(
  {
    kind: Type.Literal("range", { description: "replace an inclusive span of lines" }),
    path: PATH,
    anchor: ANCHOR,
    endAnchor: Type.String({ description: "last line of the span, found at or after anchor" }),
    text: TEXT,
    occurrence: OCCURRENCE,
  },
  { additionalProperties: false },
);

const INSERT = Type.Object(
  {
    kind: Type.Literal("insert", { description: "add lines, removing none" }),
    path: PATH,
    anchor: Type.String({
      description: 'insert after this line; "@start" and "@end" address the file ends',
    }),
    text: Type.String({ description: "lines to add" }),
    occurrence: OCCURRENCE,
  },
  { additionalProperties: false },
);

const DELETE = Type.Object(
  {
    kind: Type.Literal("delete", { description: "remove lines from a file, keeping the file" }),
    path: PATH,
    anchor: ANCHOR,
    endAnchor: Type.Optional(
      Type.String({ description: "last line to remove; omit to remove the anchor line alone" }),
    ),
    occurrence: OCCURRENCE,
  },
  { additionalProperties: false },
);

const AST = Type.Object(
  {
    kind: Type.Literal("ast", {
      description: "rewrite one structural pattern everywhere it matches",
    }),
    path: PATH,
    // A compact `enum` rather than a union of literals: same validation, a
    // quarter of the schema bytes, and the supported set stays visible.
    lang: Type.Unsafe<AstLanguage>({
      type: "string",
      enum: [...AST_LANGUAGES],
      description: "language of the pattern; any other is refused",
    }),
    pattern: Type.String({ description: "structural pattern, e.g. `console.log($A)`" }),
    rewrite: Type.String({ description: "replacement, e.g. `log($A)`" }),
    globs: Type.Optional(
      Type.Array(Type.String(), { description: "filters, e.g. `!**/*.test.ts`" }),
    ),
  },
  { additionalProperties: false },
);

export const EDIT_MEMBERS = [
  CREATE,
  REWRITE,
  DELETE_FILE,
  ANCHOR_EDIT,
  RANGE,
  INSERT,
  DELETE,
  AST,
] as const;

/**
 * The decision table is stated once, on the array, rather than repeated per
 * member: `kind` follows from two facts the caller already has - whether the
 * file exists, and what is being addressed - so no judgement is involved.
 */
export const EDIT_PARAMETERS = Type.Object({
  edits: Type.Array(Type.Union([...EDIT_MEMBERS]), {
    minItems: 1,
    description:
      "one transaction over any number of files: every anchor resolves before anything is " +
      "written, and any failure writes nothing. pick kind from the file, not from taste - " +
      "file absent: create · whole file replaced: rewrite · file removed: deleteFile · " +
      "one line: anchor · a span of lines: range · lines added: insert · lines removed: delete · " +
      "the same structural change in many places: ast",
  }),
});

/**
 * Enforced ceiling on the serialized schema, in bytes of JSON. Every union
 * member sits in the prompt prefix of every turn, so the schema is a standing
 * context cost and a new kind has to be paid for, not absorbed silently.
 * Measured at 4549; with the tool name and description the shipped definition
 * is 4730, against 2862 for the three tools it replaces. The headroom is about
 * one more member, after which the budget has to be argued rather than raised.
 */
export const EDIT_SCHEMA_BUDGET_BYTES = 5000;

export function schemaBytes(): number {
  return JSON.stringify(EDIT_PARAMETERS).length;
}

export type EditParameters = Static<typeof EDIT_PARAMETERS>;
export type Edit = EditParameters["edits"][number];
export type EditKind = Edit["kind"];

export const EDIT_KINDS = [
  "create",
  "rewrite",
  "deleteFile",
  "anchor",
  "range",
  "insert",
  "delete",
  "ast",
] as const satisfies readonly EditKind[];

export type FailureCode =
  | "invalid-transaction"
  | "dangling-symlink"
  | "symlink-loop"
  | "not-a-regular-file"
  | "unreadable"
  | "concurrent-modification"
  | "stage-failed"
  | "commit-failed"
  | "rollback-failed";

export interface StrandedFile {
  path: string;
  /** Where the pre-edit bytes were written when the file could not be restored. */
  recovery: string;
}

export interface Snapshot {
  /** The path as asked for, before symlink resolution. */
  requested: string;
  /** The regular file actually read and written. */
  resolved: string;
  text: string;
  /** sha256 of `text`; empty when the file did not exist. */
  sha: string;
  /** Permission bits to restore onto the staging file; undefined for a new file. */
  mode: number | undefined;
  existed: boolean;
  viaSymlink: boolean;
  /** >1 means rename will break the other names for this inode. */
  links: number;
  /** Identity and metadata captured with the bytes; content alone is not a lock. */
  device: number | undefined;
  inode: number | undefined;
  uid: number | undefined;
  gid: number | undefined;
  /** Rename replaces the inode, so a file owned by someone else changes owner. */
  foreignOwner: boolean;
}

/** One resolved outcome. `next: undefined` removes the file. */
export interface Change {
  resolved: string;
  next: string | undefined;
}

export interface CommitReport {
  created: string[];
  written: string[];
  removed: string[];
  /** Post-commit sha per path, for a later `expectSha`. */
  hashes: Record<string, string>;
  warnings: string[];
}

export interface TxFs {
  rename(from: string, to: string): void;
  unlink(path: string): void;
  /** Test seam for directory durability after a namespace change. */
  syncDirectory?(path: string): void;
}

export interface CommitOptions {
  /** Where pre-edit bytes are dumped if a rollback fails. Resolved only then. */
  recoveryDir: string;
  fs?: TxFs;
}
