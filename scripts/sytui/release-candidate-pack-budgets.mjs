const splitBudget = (maxLines, maxComplexity) =>
  Object.freeze({ maxLines, maxComplexity, nextSplit: "split" });

export const RELEASE_CANDIDATE_PACK_BUDGETS = Object.freeze({
  "scripts/sytui/release-candidate-pack-budgets.mjs": splitBudget(40, 2),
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
  "scripts/sytui/release-candidate-pack-publication.mjs": Object.freeze({
    maxLines: 120,
    maxComplexity: 60,
    nextSplit: "publication safety from crash recovery",
  }),
  "scripts/sytui/release-candidate-pack-publication-safety.mjs": Object.freeze({
    maxLines: 320,
    maxComplexity: 100,
    nextSplit: "ownership validation from lock recovery",
  }),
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
});
