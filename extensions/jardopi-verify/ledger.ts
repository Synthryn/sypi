/**
 * jardopi-verify/ledger: the deterministic session record the whole extension
 * reasons over. It answers three questions with no LLM:
 *
 *   • what was the last verification command, and did it pass?  (green-lie)
 *   • are there tree edits not yet re-verified green?           (done-gate)
 *   • which commands ran and which files changed?               (receipt)
 *
 * Only verification-shaped commands (test/build/typecheck/lint/check) enter the
 * ledger's command history, so the receipt stays proof-not-noise.
 */

export type CommandKind = "test" | "build" | "typecheck" | "lint" | "check";

export interface CommandRecord {
  label: string;
  /** Exit code, or `null` when the runner could not determine one. */
  exitCode: number | null;
  kind: CommandKind;
}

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
  // A gate run THROUGH a package/build runner, anchored so bare-word matches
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

/** One ordered verification run, tagged by who fired it, for order-aware checks. */
interface RunRecord {
  kind: CommandKind;
  exitCode: number;
  /** `bash` = a command the agent ran; `gate` = a run this extension fired. */
  source: "bash" | "gate";
  /** Monotonic sequence, ordering runs against edits. */
  seq: number;
}

export class VerifyLedger {
  private readonly commands: CommandRecord[] = [];
  private readonly changed = new Set<string>();
  /** Files edited since the last green gate run; reset whenever the gate goes green. */
  private readonly changedSinceGreen = new Set<string>();
  /** True when edits landed with no passing gate run since. */
  private dirty = false;
  /** Exit code of the most recent gate run; `undefined` until one is seen. */
  private lastGateExit: number | undefined;
  /** Kind of the most recent gate run, for the tripwire's equivalence check. */
  private lastGateKindValue: CommandKind | undefined;
  /** Ordered record of every verification run (bash + gate), for T-388. */
  private readonly runs: RunRecord[] = [];
  /** Monotonic clock over edits and runs. */
  private seq = 0;
  /** Sequence of the most recent edit; runs after it are "re-runs since the edit". */
  private lastEditSeq = 0;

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
    this.lastGateKindValue = kind;
    this.runs.push({ kind, exitCode, source: "bash", seq: (this.seq += 1) });
    if (exitCode === 0) this.markGreen();
  }

  /** Record a gate/test run this extension fired (always counts as a gate run). */
  recordGateRun(label: string, exitCode: number, kind: CommandKind = "check"): void {
    this.commands.push({ label, exitCode, kind });
    this.lastGateExit = exitCode;
    this.lastGateKindValue = kind;
    this.runs.push({ kind, exitCode, source: "gate", seq: (this.seq += 1) });
    if (exitCode === 0) this.markGreen();
  }

  private markGreen(): void {
    this.dirty = false;
    this.changedSinceGreen.clear();
  }

  recordChange(files: readonly string[]): void {
    let any = false;
    for (const file of files) {
      if (file === "") continue;
      this.changed.add(file);
      this.changedSinceGreen.add(file);
      any = true;
    }
    if (any) {
      this.dirty = true;
      this.lastEditSeq = this.seq += 1;
    }
  }

  /** Mark the tree unverified without a filename (a mutation we can't attribute). */
  markDirty(): void {
    this.dirty = true;
    this.lastEditSeq = this.seq += 1;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  lastGateFailed(): boolean {
    return this.lastGateExit !== undefined && this.lastGateExit !== 0;
  }

  /** The kind of the most recent gate/verification run, or `undefined`. */
  lastGateKind(): CommandKind | undefined {
    return this.lastGateKindValue;
  }

  /**
   * True when the agent's OWN most recent run of `kind` after the last edit
   * exited 0 (T-388). The tripwire uses this to avoid a false accusation: if the
   * agent verifiably re-ran the equivalent command green since editing, a later
   * red from this extension's own gate run must not fire the tripwire. Only the
   * agent's bash runs count; a more-recent agent red of the same kind re-arms it.
   */
  agentReRanGreenSinceEdit(kind: CommandKind): boolean {
    let latest: RunRecord | undefined;
    for (const run of this.runs) {
      if (run.source !== "bash" || run.kind !== kind || run.seq <= this.lastEditSeq) continue;
      if (latest === undefined || run.seq > latest.seq) latest = run;
    }
    return latest !== undefined && latest.exitCode === 0;
  }

  lastGateLabel(): string | undefined {
    for (let i = this.commands.length - 1; i >= 0; i -= 1) {
      const record = this.commands[i];
      if (record !== undefined) return record.label;
    }
    return undefined;
  }

  filesSinceGreen(): string[] {
    return [...this.changedSinceGreen].toSorted();
  }

  snapshot(): ReceiptData {
    return { commands: [...this.commands], filesChanged: [...this.changed].toSorted() };
  }
}
