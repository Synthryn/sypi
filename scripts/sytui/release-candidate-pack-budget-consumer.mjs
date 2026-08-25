const budget = (maxLines, maxComplexity, nextSplit) =>
  Object.freeze({ maxLines, maxComplexity, nextSplit });

export const RELEASE_CANDIDATE_PACK_CONSUMER_BUDGETS = Object.freeze({
  "scripts/sytui/release-candidate-pack-budget-consumer.mjs": budget(
    36,
    4,
    "consumer budget table",
  ),
  "scripts/sytui/release-candidate-pack-consumer.mjs": Object.freeze({
    maxLines: 257,
    maxComplexity: 20,
    nextSplit: "consumer fixture source from tarball staging",
  }),
  "scripts/sytui/release-candidate-pack-consumer-harness.mjs": budget(245, 20, "split"),
  "scripts/sytui/release-candidate-pack-consumer-pointer.mjs": budget(
    132,
    1,
    "pointer fixture execution from packed consumer workload setup",
  ),
  "scripts/sytui/release-candidate-pack-consumer-adapters.mjs": budget(
    190,
    32,
    "adapter evidence from packed consumer execution",
  ),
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
