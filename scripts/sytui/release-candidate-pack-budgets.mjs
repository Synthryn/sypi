const splitBudget = (maxLines, maxComplexity) =>
  Object.freeze({ maxLines, maxComplexity, nextSplit: "split" });

export const RELEASE_CANDIDATE_PACK_BUDGETS = Object.freeze({
  "scripts/sytui/release-candidate-pack-budgets.mjs": splitBudget(21, 2),
  "scripts/sytui/release-candidate-pack-validation.mjs": Object.freeze({
    maxLines: 261,
    maxComplexity: 44,
    nextSplit: "receipt admission from consumer process supervision",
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
