import { RELEASE_CANDIDATE_PACK_PUBLICATION_BUDGETS } from "./release-candidate-pack-budget-publication.mjs";

const budget = (maxLines, maxComplexity, nextSplit) =>
  Object.freeze({ maxLines, maxComplexity, nextSplit });

export const RELEASE_CANDIDATE_PACK_BUDGETS = Object.freeze({
  "scripts/sytui/release-candidate-pack-budgets.mjs": budget(72, 2, "split"),
  "scripts/sytui/release-candidate-pack-validation.mjs": Object.freeze({
    maxLines: 150,
    maxComplexity: 44,
    nextSplit: "receipt admission from consumer process supervision",
  }),
  "scripts/sytui/release-candidate-pack-process.mjs": Object.freeze({
    maxLines: 56,
    maxComplexity: 8,
    nextSplit: "consumer installation from receipt process supervision",
  }),
  "scripts/sytui/release-candidate-pack-process-environment.mjs": budget(
    68,
    8,
    "environment allowlist from child failure redaction",
  ),
  "scripts/sytui/release-candidate-pack-process-command.mjs": budget(
    20,
    4,
    "command execution from child failure redaction",
  ),
  "scripts/sytui/release-candidate-pack-install.mjs": budget(
    31,
    4,
    "consumer install command from process environment policy",
  ),
  "scripts/sytui/release-candidate-pack-publication.mjs": Object.freeze({
    maxLines: 125,
    maxComplexity: 60,
    nextSplit: "publication safety from crash recovery",
  }),
  "scripts/sytui/release-candidate-pack-publication-safety.mjs": Object.freeze({
    maxLines: 40,
    maxComplexity: 2,
    nextSplit: "publication facade from focused safety modules",
  }),
  "scripts/sytui/release-candidate-pack-publication-ownership.mjs": Object.freeze({
    maxLines: 260,
    maxComplexity: 80,
    nextSplit: "path admission from marker ownership validation",
  }),
  ...RELEASE_CANDIDATE_PACK_PUBLICATION_BUDGETS,
  "scripts/sytui/release-candidate-pack-publication-journal-write.mjs": budget(80, 20, "journal"),
  "scripts/sytui/release-candidate-pack-publication-journal.mjs": Object.freeze({
    maxLines: 120,
    maxComplexity: 30,
    nextSplit: "journal admission from atomic journal writes",
  }),
  "scripts/sytui/release-candidate-pack-publication-lock-recovery.mjs": Object.freeze({
    maxLines: 320,
    maxComplexity: 100,
    nextSplit: "lock acquisition from crash recovery",
  }),
  "scripts/sytui/release-candidate-pack-publication-transaction.mjs": budget(100, 30, "txn"),
  "scripts/sytui/release-candidate-pack-receipt.mjs": Object.freeze({
    maxLines: 136,
    maxComplexity: 44,
    nextSplit: "receipt construction from receipt admission",
  }),
  "scripts/sytui/release-candidate-pack-consumer.mjs": Object.freeze({
    maxLines: 257,
    maxComplexity: 20,
    nextSplit: "consumer fixture source from tarball staging",
  }),
  "scripts/sytui/release-candidate-pack-consumer-harness.mjs": budget(239, 20, "split"),
  "scripts/sytui/release-candidate-pack-consumer-semantics.mjs": budget(
    174,
    1,
    "semantic fixture execution from packed consumer workload setup",
  ),
  "scripts/sytui/release-candidate-pack-consumer-semantics-validation.mjs": budget(
    73,
    28,
    "semantic receipt admission from bounded evidence validation",
  ),
});
