/**
 * The batch: one array of edits over any number of files, applied as one call.
 *
 * Every anchor and every pattern resolves in memory, across every file, before
 * the transaction opens - so a batch that cannot be resolved costs a turn and no
 * disk state, and the refusal names every file and anchor that failed rather
 * than the first one. Partial application is impossible by construction: nothing
 * reaches `commit` until the whole plan holds.
 */
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { type AstDeps, type AstEdit, type AstRunner, resolveAstEdit } from "./ast-resolve.ts";
import {
  type FileEditContext,
  type ResolvedChange,
  resolveTextEdit,
  type TextEdit,
} from "./resolvers.ts";
import type { Edit, EditKind } from "./schema.ts";
import {
  type Change,
  type CommitOptions,
  commit,
  type CommitReport,
  EditTransactionError,
  snapshot,
  type Snapshot,
  type TxFs,
} from "./transaction.ts";

/** Kinds that address the file as a whole; the rest address lines within it. */
const WHOLE_FILE_KINDS = new Set<EditKind>(["create", "rewrite", "deleteFile"]);

export interface ApplyDeps {
  cwd: string;
  /** Where pre-edit bytes land if a rollback fails. Touched only on that path. */
  recoveryDir: string;
  /** Supplied only when the batch carries an `ast` edit. */
  run?: AstRunner;
  signal?: AbortSignal | undefined;
  fs?: TxFs;
}

/** One edit that could not be resolved. Every field is what the caller must fix. */
export interface EditFailure {
  path: string;
  kind: EditKind;
  /** The anchor the edit named, when the kind has one. */
  anchor: string | undefined;
  message: string;
}

export interface EditPlan {
  snapshots: Snapshot[];
  changes: Change[];
  /** Per-file receipt lines, in the order the files were first touched. */
  receipts: string[];
}

export type PlanResult = { ok: true; plan: EditPlan } | { ok: false; failures: EditFailure[] };

export type ApplyResult =
  | { ok: true; report: CommitReport; receipts: string[] }
  | { ok: false; message: string; failures: EditFailure[] };

function anchorOf(edit: Edit): string | undefined {
  return "anchor" in edit ? edit.anchor : undefined;
}

function fail(edit: Edit, message: string): EditFailure {
  return { path: edit.path, kind: edit.kind, anchor: anchorOf(edit), message };
}

/** One target file, its snapshot, and the edits queued against it, in call order. */
interface FileGroup {
  snap: Snapshot;
  context: FileEditContext;
  edits: TextEdit[];
  /** Set once an edit resolves; `next: undefined` removes the file. */
  next: string | undefined;
  touched: boolean;
  receipts: string[];
}

/**
 * Snapshots are cached twice - by the path as written and by the real file it
 * resolves to - so a symlink and its target are one group rather than two
 * commits racing over the same inode.
 */
class Targets {
  readonly order: string[] = [];
  private readonly byResolved = new Map<string, FileGroup>();
  private readonly byRequested = new Map<string, string>();

  constructor(private readonly cwd: string) {}

  /** Throws {@link EditTransactionError} for a path that cannot be snapshotted. */
  get(path: string): FileGroup {
    const abs = isAbsolute(path) ? path : join(this.cwd, path);
    const known = this.byRequested.get(abs);
    if (known !== undefined) return this.byResolved.get(known) as FileGroup;

    const snap = snapshot(path, this.cwd);
    const existing = this.byResolved.get(snap.resolved);
    if (existing !== undefined) {
      this.byRequested.set(abs, snap.resolved);
      return existing;
    }
    const group: FileGroup = {
      snap,
      context: { path, text: snap.text, existed: snap.existed },
      edits: [],
      next: snap.existed ? snap.text : undefined,
      touched: false,
      receipts: [],
    };
    this.byResolved.set(snap.resolved, group);
    this.byRequested.set(abs, snap.resolved);
    this.order.push(snap.resolved);
    return group;
  }

  groups(): FileGroup[] {
    return this.order.map((resolved) => this.byResolved.get(resolved) as FileGroup);
  }
}

/**
 * A whole-file kind and a line kind on one path contradict each other: the line
 * edit addresses text the whole-file edit is replacing wholesale. Two whole-file
 * kinds on one path are the same defect - the second silently decides the file.
 */
function conflictingKinds(edits: readonly TextEdit[]): string | undefined {
  const whole = edits.filter((edit) => WHOLE_FILE_KINDS.has(edit.kind));
  if (whole.length === 0) return undefined;
  const first = whole[0] as TextEdit;
  if (whole.length > 1) {
    return (
      `two whole-file edits (kind:${first.kind} and kind:${(whole[1] as TextEdit).kind}) ` +
      "address this file in one call - send one of them"
    );
  }
  if (edits.length > 1) {
    const other = edits.find((edit) => !WHOLE_FILE_KINDS.has(edit.kind)) as TextEdit;
    return (
      `kind:${first.kind} replaces the whole file but kind:${other.kind} edits lines in it ` +
      "- send the whole file, or send only line edits"
    );
  }
  return undefined;
}

function applyResolved(group: FileGroup, change: ResolvedChange): void {
  group.next = change.next;
  group.touched = true;
  group.context = {
    path: group.context.path,
    text: change.next ?? "",
    existed: change.next !== undefined,
  };
  group.receipts.push(change.summary, ...change.notes, ...change.warnings);
}

/**
 * Resolve one file's edits in call order, each against the text the previous one
 * produced. The first failure stops this file - later edits address lines the
 * failed one was going to write - but never the other files, so one call reports
 * every file that needs fixing.
 */
function resolveGroup(group: FileGroup, failures: EditFailure[]): void {
  const conflict = conflictingKinds(group.edits);
  if (conflict !== undefined) {
    const edit = group.edits[0] as TextEdit;
    failures.push(fail(edit, `edit ${edit.path}: ${conflict}`));
    return;
  }
  for (const edit of group.edits) {
    const result = resolveTextEdit(edit, group.context);
    if (!result.ok) {
      failures.push(fail(edit, result.message));
      return;
    }
    const change = result.changes[0];
    if (change === undefined) continue;
    applyResolved(group, change);
  }
}

/**
 * The parser reports files this call never named, so their snapshots are taken
 * here and the same bytes the rewrite was computed from are the bytes the
 * transaction verifies. A file a text edit already changed is refused rather
 * than rewritten from the stale copy on disk.
 */
async function resolveAstEdits(
  edits: readonly AstEdit[],
  targets: Targets,
  deps: ApplyDeps,
  failures: EditFailure[],
): Promise<void> {
  const run = deps.run;
  if (run === undefined) {
    for (const edit of edits) {
      failures.push(
        fail(edit, `edit ${edit.path}: kind:ast is unavailable here - use kind:range instead`),
      );
    }
    return;
  }

  const astDeps: AstDeps = {
    run,
    readFile: (path) => targets.get(path).snap.text,
    exists: (path) => existsSync(isAbsolute(path) ? path : join(deps.cwd, path)),
    signal: deps.signal,
  };

  for (const edit of edits) {
    try {
      const result = await resolveAstEdit(edit, astDeps);
      if (!result.ok) {
        failures.push(fail(edit, result.message));
        continue;
      }
      for (const change of result.changes) {
        const group = targets.get(change.path);
        if (group.touched) {
          failures.push(
            fail(
              edit,
              `edit ${change.path}: another edit in this call already changed this file ` +
                "- send the structural edit in its own call",
            ),
          );
          continue;
        }
        applyResolved(group, change);
      }
    } catch (error) {
      if (!(error instanceof EditTransactionError)) throw error;
      failures.push(fail(edit, error.message));
    }
  }
}

/**
 * Phases one to four: group, snapshot, route, resolve. Nothing here touches the
 * tree, so a plan that fails costs nothing and reports every edit that has to
 * change before the call can succeed.
 */
export async function planEdits(edits: readonly Edit[], deps: ApplyDeps): Promise<PlanResult> {
  const failures: EditFailure[] = [];
  const targets = new Targets(deps.cwd);
  const astEdits: AstEdit[] = [];

  for (const edit of edits) {
    if (edit.kind === "ast") {
      astEdits.push(edit);
      continue;
    }
    try {
      targets.get(edit.path).edits.push(edit);
    } catch (error) {
      if (!(error instanceof EditTransactionError)) throw error;
      failures.push(fail(edit, error.message));
    }
  }

  for (const group of targets.groups()) {
    if (group.edits.length > 0) resolveGroup(group, failures);
  }
  if (astEdits.length > 0) await resolveAstEdits(astEdits, targets, deps, failures);

  if (failures.length > 0) return { ok: false, failures };

  const snapshots: Snapshot[] = [];
  const changes: Change[] = [];
  const receipts: string[] = [];
  for (const group of targets.groups()) {
    if (!group.touched) continue;
    snapshots.push(group.snap);
    changes.push({ resolved: group.snap.resolved, next: group.next });
    receipts.push(...group.receipts);
  }
  return { ok: true, plan: { snapshots, changes, receipts } };
}

/** The refusal a failed plan returns: what happened, the remedy, then every failure. */
export function failureMessage(failures: readonly EditFailure[]): string {
  const head =
    failures.length === 1
      ? "edit: 1 edit could not be applied and nothing was written - fix it and retry"
      : `edit: ${failures.length} edits could not be applied and nothing was written - fix each and retry`;
  const rows = failures.map((failure) => {
    const anchor = failure.anchor === undefined ? "" : ` anchor ${failure.anchor}`;
    return `  kind:${failure.kind} ${failure.path}${anchor}\n  ${failure.message}`;
  });
  return [head, ...rows].join("\n");
}

/**
 * Plan, then commit. The only path that writes anything is a plan that resolved
 * every edit in every file, so a batch is all-or-nothing up to the per-file
 * atomicity the transaction documents.
 */
export async function applyEdits(edits: readonly Edit[], deps: ApplyDeps): Promise<ApplyResult> {
  const planned = await planEdits(edits, deps);
  if (!planned.ok) {
    return { ok: false, message: failureMessage(planned.failures), failures: planned.failures };
  }

  const options: CommitOptions =
    deps.fs === undefined
      ? { recoveryDir: deps.recoveryDir }
      : { recoveryDir: deps.recoveryDir, fs: deps.fs };
  try {
    const report = commit(planned.plan.snapshots, planned.plan.changes, options);
    return { ok: true, report, receipts: planned.plan.receipts };
  } catch (error) {
    if (!(error instanceof EditTransactionError)) throw error;
    return { ok: false, message: error.message, failures: [] };
  }
}
