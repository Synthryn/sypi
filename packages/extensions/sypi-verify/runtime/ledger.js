/**
 * The deterministic session record the extension reasons over: was the last
 * verification command green, are there edits not yet re-verified, and which
 * commands/files changed. Only verification-shaped commands enter the
 * history, so the receipt stays proof-not-noise.
 */
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
/**
 * Classify a shell command line as a verification command. Matching is on
 * whole-word tokens, most-specific-first, so `npm run build` is a build and
 * `npm run check` is a check. Returns `undefined` for anything that is not a
 * recognizable verify command (it will not touch the gate ledger).
 */
export function commandKind(command) {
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
export class VerifyLedger {
  commands = [];
  changed = new Set();
  /** Files edited since the last green gate run; reset whenever the gate goes green. */
  changedSinceGreen = new Set();
  /** True when edits landed with no passing gate run since. */
  dirty = false;
  /** Exit code of the most recent gate run; `undefined` until one is seen. */
  lastGateExit;
  /** Kind of the most recent gate run, for the tripwire's equivalence check. */
  lastGateKindValue;
  /** Ordered record of every verification run (bash + gate). */
  runs = [];
  /** Monotonic clock over edits and runs. */
  seq = 0;
  /** Sequence of the most recent edit; runs after it are "re-runs since the edit". */
  lastEditSeq = 0;
  /**
   * Record a shell command's outcome. Non-verification commands are ignored.
   * A verification command with a known exit code also updates the gate state:
   * exit 0 clears the unverified flag; nonzero leaves it (still not green).
   */
  recordCommand(label, exitCode) {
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
  recordGateRun(label, exitCode, kind = "check") {
    this.commands.push({ label, exitCode, kind });
    this.lastGateExit = exitCode;
    this.lastGateKindValue = kind;
    this.runs.push({ kind, exitCode, source: "gate", seq: (this.seq += 1) });
    if (exitCode === 0) this.markGreen();
  }
  markGreen() {
    this.dirty = false;
    this.changedSinceGreen.clear();
  }
  recordChange(files) {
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
  markDirty() {
    this.dirty = true;
    this.lastEditSeq = this.seq += 1;
  }
  isDirty() {
    return this.dirty;
  }
  lastGateFailed() {
    return this.lastGateExit !== undefined && this.lastGateExit !== 0;
  }
  /** The kind of the most recent gate/verification run, or `undefined`. */
  lastGateKind() {
    return this.lastGateKindValue;
  }
  /**
   * True when the agent's OWN most recent run of `kind` after the last edit
   * exited 0. The tripwire uses this to avoid a false accusation: only the
   * agent's bash runs count; a more-recent agent red of the same kind re-arms it.
   */
  agentReRanGreenSinceEdit(kind) {
    let latest;
    for (const run of this.runs) {
      if (run.source !== "bash" || run.kind !== kind || run.seq <= this.lastEditSeq) continue;
      if (latest === undefined || run.seq > latest.seq) latest = run;
    }
    return latest !== undefined && latest.exitCode === 0;
  }
  lastGateLabel() {
    for (let i = this.commands.length - 1; i >= 0; i -= 1) {
      const record = this.commands[i];
      if (record !== undefined) return record.label;
    }
    return undefined;
  }
  filesSinceGreen() {
    return [...this.changedSinceGreen].toSorted(compareText);
  }
  snapshot() {
    return { commands: [...this.commands], filesChanged: [...this.changed].toSorted(compareText) };
  }
}
