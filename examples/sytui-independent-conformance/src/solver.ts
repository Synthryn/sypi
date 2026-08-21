import { sha256Canonical, type JsonValue } from "./json.js";
import { solveCellFrameCorpus } from "./solver-frame.js";
import { solveLayoutCorpus } from "./solver-layout.js";
import { solveSemanticCorpus } from "./solver-semantic.js";
import { solveTransactionCorpus } from "./solver-transaction.js";
import type { CorpusReport } from "./solver-types.js";

export type { CorpusReport, RecoveryReport, RecoveryResult, VectorResult } from "./solver-types.js";
export { solveCellFrameCorpus } from "./solver-frame.js";
export { solveLayoutCorpus } from "./solver-layout.js";
export { solveRecoveryCorpus } from "./solver-recovery.js";
export { solveSemanticCorpus } from "./solver-semantic.js";
export { solveTransactionCorpus } from "./solver-transaction.js";

export function corpusIdentity(fixtures: readonly JsonValue[]): string {
  return sha256Canonical(fixtures);
}

export function solveCorpus(
  fixtures: Readonly<{
    readonly semantic: JsonValue;
    readonly layout: JsonValue;
    readonly frames: JsonValue;
    readonly transactions: JsonValue;
  }>,
): CorpusReport {
  const all = [fixtures.semantic, fixtures.layout, fixtures.frames, fixtures.transactions];
  return {
    semantic: solveSemanticCorpus(fixtures.semantic),
    layout: solveLayoutCorpus(fixtures.layout),
    frames: solveCellFrameCorpus(fixtures.frames),
    transactions: solveTransactionCorpus(fixtures.transactions),
    fixtureIdentity: corpusIdentity(all),
  };
}
