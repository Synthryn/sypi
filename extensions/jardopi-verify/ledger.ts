/**
 * jardopi-verify/ledger — the deterministic session record the whole extension
 * reasons over. It answers three questions with no LLM:
 *
 *   • what was the last verification command, and did it pass?  (green-lie)
 *   • are there tree edits not yet re-verified green?           (done-gate)
 *   • which commands ran and which files changed?               (receipt)
 *
 * Only verification-shaped commands (test/build/typecheck/lint/check) enter the
 * ledger's command history, so the receipt stays proof-not-noise.
 */

/** The kind of verification a command performs, or `undefined` if it is not one. */
export type CommandKind = "test" | "build" | "typecheck" | "lint" | "check";

/** One recorded verification command and its outcome. */
export interface CommandRecord {
  label: string;
  /** Exit code, or `null` when the runner could not determine one. */
  exitCode: number | null;
  kind: CommandKind;
}

/** The data a receipt is assembled from — a read-only view of the ledger. */
export interface ReceiptData {
  commands: CommandRecord[];
  filesChanged: string[];
}

/**
 * Classify a shell command line as a verification command. Matching is on
 * whole-word tokens, most-specific-first, so `npm run build` is a build and
 * `npm run check` is a check. Returns `undefined` for anything that is not a
 * recognizable verify command (it will not touch the gate ledger).
 */
export function commandKind(command: string): CommandKind | undefined {
  const c = command.toLowerCase();
  // Named tools invoked directly are unambiguous gates.
  if (/\b(vitest|jest|mocha|pytest|ava|jasmine)\b/.test(c)) return "test";
  if (/\b(tsc|typecheck|type-check)\b/.test(c)) return "typecheck";
  if (/\b(eslint|oxlint|biome|ruff)\b/.test(c)) return "lint";
  if (/\bpre-commit\b/.test(c)) return "check";
  // A gate run THROUGH a package/build runner — anchored so bare-word matches
  // in non-gate commands (`grep test src/`, `docker build`, `git check-ignore`,
  // `cat test.txt`) never register as the gate and fire a false green-lie block.
  const m =
    /\b(?:npm run|npm|pnpm run|pnpm|yarn|bun run|bun|go|cargo|make|just)\s+(?:[\w:-]+\s+)*(test|check|build|lint|typecheck)\b/.exec(
      c,
    );
  const verb = m?.[1];
  if (verb === "test") return "test";
  if (verb === "lint") return "lint";
  if (verb === "typecheck") return "typecheck";
  if (verb === "build") return "build";
  if (verb === "check") return "check";
  return undefined;
}

/** Mutable per-session verification ledger. */
export class VerifyLedger {
  private readonly commands: CommandRecord[] = [];
  private readonly changed = new Set<string>();
  /** Files edited since the last green gate run — reset whenever the gate goes green. */
  private readonly changedSinceGreen = new Set<string>();
  /** True when edits landed with no passing gate run since. */
  private dirty = false;
  /** Exit code of the most recent gate run; `undefined` until one is seen. */
  private lastGateExit: number | undefined;

  /**
   * Record a shell command's outcome. Non-verification commands are ignored.
   * A verification command with a known exit code also updates the gate state:
   * exit 0 clears the unverified flag; nonzero leaves it (still not green).
   */
  recordCommand(label: string, exitCode: number | null): void {
    const kind = commandKind(label);
    if (kind === undefined) return;
    this.commands.push({ label, exitCode, kind });
    if (exitCode === null) return;
    this.lastGateExit = exitCode;
    if (exitCode === 0) this.markGreen();
  }

  /** Record a gate/test run this extension fired (always counts as a gate run). */
  recordGateRun(label: string, exitCode: number, kind: CommandKind = "check"): void {
    this.commands.push({ label, exitCode, kind });
    this.lastGateExit = exitCode;
    if (exitCode === 0) this.markGreen();
  }

  /** A passing gate clears the unverified flag and the since-green delta. */
  private markGreen(): void {
    this.dirty = false;
    this.changedSinceGreen.clear();
  }

  /** Record that files were mutated; the tree is now unverified until re-checked. */
  recordChange(files: readonly string[]): void {
    let any = false;
    for (const file of files) {
      if (file === "") continue;
      this.changed.add(file);
      this.changedSinceGreen.add(file);
      any = true;
    }
    if (any) this.dirty = true;
  }

  /** Mark the tree unverified without a filename (a mutation we can't attribute). */
  markDirty(): void {
    this.dirty = true;
  }

  /** Are there tree edits with no passing gate run since? */
  isDirty(): boolean {
    return this.dirty;
  }

  /** Did the most recent gate run fail (and none has passed since)? */
  lastGateFailed(): boolean {
    return this.lastGateExit !== undefined && this.lastGateExit !== 0;
  }

  /** Label of the most recent gate command, for the tripwire message. */
  lastGateLabel(): string | undefined {
    for (let i = this.commands.length - 1; i >= 0; i -= 1) {
      const record = this.commands[i];
      if (record !== undefined) return record.label;
    }
    return undefined;
  }

  /** Files edited since the last green gate run (empty right after a green). */
  filesSinceGreen(): string[] {
    return [...this.changedSinceGreen].toSorted();
  }

  /** A read-only snapshot for receipt assembly. */
  snapshot(): ReceiptData {
    return { commands: [...this.commands], filesChanged: [...this.changed].toSorted() };
  }
}
