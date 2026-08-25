/**
 * The edit corpus: one directory per case, loaded and validated as data.
 *
 * A case is `input/` (the tree as it starts), `expected/` (the tree a correct
 * edit produces), `prompt.md` (what a model is asked, in task words that never
 * name an op - naming one would answer the question this benchmark asks), and
 * `case.json` (what the case is for, plus a recorded solution). The recorded
 * solution is validated against the shipped ast_edit schema, so a case that
 * drifts out of the tool's own contract fails the gate rather than the
 * benchmark.
 */
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import { AST_EDIT_OPS, AST_EDIT_SOLUTION, type AstEditOp, type AstEditParams } from "./schema.ts";

export const CORPUS_DIR = join(dirname(fileURLToPath(import.meta.url)), "corpus");

/** What kind of editing situation a case encodes; the report groups on it. */
export const EDIT_CATEGORIES = [
  "single-line",
  "in-function",
  "new-file",
  "new-method",
  "multi-file",
  "removal",
  "whole-file",
  "structural",
] as const;

export type EditCategory = (typeof EDIT_CATEGORIES)[number];

export const DIFFICULTIES = ["easy", "medium", "hard", "nightmare"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

const CASE_META = Type.Object(
  {
    title: Type.String(),
    /** The fixture repository the case draws from; the corpus spans more than one. */
    repo: Type.String({ minLength: 1 }),
    category: Type.Unsafe<EditCategory>({ type: "string", enum: [...EDIT_CATEGORIES] }),
    difficulty: Type.Unsafe<Difficulty>({ type: "string", enum: [...DIFFICULTIES] }),
    /** The ops a minimal correct solution uses. Anything else is a wrong op. */
    expectedOps: Type.Array(Type.String(), { minItems: 1 }),
    /** The real situation this case encodes, in one sentence. */
    why: Type.String(),
    /** An external binary the case cannot run without. */
    requires: Type.Optional(Type.Literal("ast-parser")),
    solution: Type.Array(Type.Unknown(), { minItems: 1 }),
  },
  { additionalProperties: false },
);

type CaseMeta = Static<typeof CASE_META>;

export interface EditCase {
  readonly id: string;
  readonly dir: string;
  readonly title: string;
  readonly repo: string;
  readonly category: EditCategory;
  readonly difficulty: Difficulty;
  readonly expectedOps: readonly AstEditOp[];
  readonly why: string;
  readonly requires: "ast-parser" | undefined;
  readonly prompt: string;
  /** A recorded correct call, in the tool's own schema. */
  readonly solution: readonly AstEditParams[];
  readonly inputFiles: readonly string[];
  readonly expectedFiles: readonly string[];
}

/** Every file under `root`, relative and sorted, so two trees compare in order. */
export function listFiles(root: string, sub = ""): string[] {
  const here = join(root, sub);
  const files: string[] = [];
  for (const entry of readdirSync(here, { withFileTypes: true })) {
    const rel = sub === "" ? entry.name : `${sub}/${entry.name}`;
    if (entry.isDirectory()) files.push(...listFiles(root, rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files.toSorted();
}

function firstError(schema: TSchema, value: unknown): string {
  return [...Value.Errors(schema, value)][0]?.message ?? "invalid";
}

function readMeta(dir: string): CaseMeta {
  const raw: unknown = JSON.parse(readFileSync(join(dir, "case.json"), "utf8"));
  if (!Value.Check(CASE_META, raw)) {
    throw new Error(`case.json is not a case: ${firstError(CASE_META, raw)}`);
  }
  return raw;
}

/**
 * The recorded solution is checked against the shipped parameters rather than a
 * copy of them, so a schema change that invalidates a case is caught here.
 */
function readSolution(meta: CaseMeta, id: string): AstEditParams[] {
  const edits = meta.solution;
  if (!Value.Check(AST_EDIT_SOLUTION, { solution: edits })) {
    throw new Error(
      `${id}: recorded solution does not validate against the ast_edit schema: ` +
        firstError(AST_EDIT_SOLUTION, { solution: edits }),
    );
  }
  return edits as AstEditParams[];
}

export function loadCase(dir: string): EditCase {
  const id = dir.split(sep).at(-1) ?? dir;
  const meta = readMeta(dir);
  const solution = readSolution(meta, id);
  return {
    id,
    dir,
    title: meta.title,
    repo: meta.repo,
    category: meta.category,
    difficulty: meta.difficulty,
    expectedOps: meta.expectedOps as AstEditOp[],
    why: meta.why,
    requires: meta.requires,
    prompt: readFileSync(join(dir, "prompt.md"), "utf8").trim(),
    solution,
    inputFiles: listFiles(join(dir, "input")),
    expectedFiles: listFiles(join(dir, "expected")),
  };
}

export function loadCorpus(root: string = CORPUS_DIR): EditCase[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => loadCase(join(root, entry.name)))
    .toSorted((a, b) => a.id.localeCompare(b.id));
}

/** Fixture problems a case can have that no candidate could survive. */
export function validateCase(editCase: EditCase): string[] {
  const issues: string[] = [];
  if (editCase.prompt === "") issues.push("prompt.md is empty");
  if (editCase.inputFiles.length === 0) issues.push("input/ is empty");
  if (editCase.expectedFiles.length === 0) issues.push("expected/ is empty");
  if (editCase.solution.length === 0) issues.push("case.json carries no solution");

  const ops = new Set(editCase.solution.map((call) => call.op));
  for (const op of editCase.expectedOps) {
    if (!ops.has(op)) issues.push(`expectedOps names ${op}, which the solution never uses`);
  }
  for (const op of ops) {
    if (!editCase.expectedOps.includes(op)) {
      issues.push(`the solution uses ${op}, which expectedOps does not allow`);
    }
  }

  // A prompt that names an op hands the model the answer the benchmark is asking for.
  // The list is the shipped one, so an op added to the schema is checked without a re-edit here.
  for (const op of AST_EDIT_OPS) {
    if (new RegExp(`op:${op}\\b`).test(editCase.prompt)) {
      issues.push(`prompt.md names op:${op}, which gives away the op selection`);
    }
  }

  // Every input file must survive in expected/: ast-grep can rewrite content
  // but cannot create or delete files, so a file that vanishes from the tree
  // is a case the tool cannot express, whatever the solution claims.
  for (const file of editCase.inputFiles) {
    if (!editCase.expectedFiles.includes(file)) {
      issues.push(`input/${file} is not in expected/ and ast-grep cannot delete files`);
    }
  }

  const sameFiles =
    editCase.inputFiles.length === editCase.expectedFiles.length &&
    editCase.inputFiles.every((file, index) => editCase.expectedFiles[index] === file);
  const sameContents =
    sameFiles &&
    editCase.expectedFiles.every(
      (file) =>
        readFileSync(join(editCase.dir, "input", file), "utf8") ===
        readFileSync(join(editCase.dir, "expected", file), "utf8"),
    );
  if (sameContents) {
    issues.push("expected/ is identical to input/ - the case asks for no change");
  }
  return issues;
}

/**
 * Copy a case's `input/` into a working directory the candidate may write to.
 * The copy is the only tree a run is entitled to change; `fingerprintTree`
 * below is what proves the corpus itself came through untouched.
 */
export function materialize(editCase: EditCase, workdir: string): void {
  mkdirSync(workdir, { recursive: true });
  cpSync(join(editCase.dir, "input"), workdir, { recursive: true });
}

/**
 * Every file under `root` as path-to-content-hash. Hashed over bytes rather
 * than decoded text, so the comparison it feeds means byte-identical and not
 * merely equal-once-decoded.
 */
export function fingerprintTree(root: string): ReadonlyMap<string, string> {
  const digests = new Map<string, string>();
  for (const file of listFiles(root)) {
    digests.set(
      file,
      createHash("sha256")
        .update(readFileSync(join(root, file)))
        .digest("hex"),
    );
  }
  return digests;
}

/** What changed between two fingerprints of the same tree, in path order. */
export function treeChanges(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  const changes: string[] = [];
  for (const [file, digest] of before) {
    if (!after.has(file)) changes.push(`removed ${file}`);
    else if (after.get(file) !== digest) changes.push(`changed ${file}`);
  }
  for (const file of after.keys()) {
    if (!before.has(file)) changes.push(`added ${file}`);
  }
  return changes.toSorted();
}

/**
 * A run wrote into the committed corpus. Fatal rather than reported: the
 * corpus is the ground truth every remaining case is scored against, so a run
 * that continues past this point is measuring a tree nobody authored.
 */
export class CorpusMutatedError extends Error {
  readonly changes: readonly string[];

  constructor(culprit: string, changes: readonly string[]) {
    super(`${culprit} wrote into the corpus, which a run may only read: ${changes.join(", ")}`);
    this.name = "CorpusMutatedError";
    this.changes = changes;
  }
}

/** Throw unless the corpus is byte-identical to the fingerprint taken before a run. */
export function assertCorpusUnchanged(
  before: ReadonlyMap<string, string>,
  culprit: string,
  root: string = CORPUS_DIR,
): void {
  const changes = treeChanges(before, fingerprintTree(root));
  if (changes.length > 0) throw new CorpusMutatedError(culprit, changes);
}
