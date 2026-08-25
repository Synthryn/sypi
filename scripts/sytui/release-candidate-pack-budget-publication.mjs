const budget = (maxLines, maxComplexity, nextSplit) =>
  Object.freeze({ maxLines, maxComplexity, nextSplit });

export const RELEASE_CANDIDATE_PACK_PUBLICATION_BUDGETS = Object.freeze({
  "scripts/sytui/release-candidate-pack-budget-publication.mjs": budget(
    50,
    4,
    "publication budget table",
  ),
  "scripts/sytui/release-candidate-pack-publication-parent.mjs": budget(
    52,
    14,
    "parent identity and descriptor lifetime",
  ),
  "scripts/sytui/release-candidate-pack-publication-parent-binding.mjs": budget(
    100,
    16,
    "descriptor-bound publication mutations",
  ),
  "scripts/sytui/release-candidate-pack-publication-rename.mjs": budget(
    56,
    16,
    "descriptor-bound rename operations",
  ),
  "scripts/sytui/release-candidate-pack-publication-create.mjs": budget(
    100,
    24,
    "descriptor-bound file creation and reads",
  ),
  "scripts/sytui/release-candidate-pack-publication-stat.mjs": budget(
    56,
    16,
    "descriptor-bound path inspection",
  ),
  "scripts/sytui/release-candidate-pack-publication-lock-create.mjs": budget(
    48,
    12,
    "lock admission from publication file creation",
  ),
  "scripts/sytui/release-candidate-pack-publication-remove.mjs": budget(
    64,
    16,
    "descriptor-bound recursive cleanup",
  ),
  "scripts/sytui/release-candidate-pack-publication-durability.mjs": budget(
    32,
    8,
    "publication durability helpers",
  ),
});
