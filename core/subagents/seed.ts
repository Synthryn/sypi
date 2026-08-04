/**
 * sypi-core/subagents/seed — the roster's on-disk lifecycle.
 *
 * Shipped from the coding-agent package: the hash-sidecar seeding lifecycle
 * (seedRoster / markRosterFileEdited / rewriteRosterFileEdited), the renamed
 * role + prior-hash registries, and the load-all-defs entry point.
 */
export {
  PRIOR_ROSTER_FILE_HASHES,
  RENAMED_ROLE_SEEDS,
  SEED_EDITED,
  markRosterFileEdited,
  rewriteRosterFileEdited,
  seedRoster,
  type SeedRosterOptions,
} from "../../packages/coding-agent/src/core/subagent-roster-seed.ts";
export { loadAllSubagentDefinitions as loadAllDefs } from "../../packages/coding-agent/src/core/subagent-host-policy.ts";
