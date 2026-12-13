import type { DatabaseSync } from "node:sqlite";

export const COMPACTION_SCHEMA_OBJECTS = [
  "context_attempts_v6",
  "context_checkpoints_v6",
  "context_attempts_scope_v6",
  "context_checkpoints_scope_v6",
  "context_projections_v6",
] as const;
export function createCompactionSchema(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE context_attempts_v6 (
      sequence INTEGER PRIMARY KEY, runtime_id TEXT NOT NULL, history_id TEXT NOT NULL,
      session_id TEXT NOT NULL, profile_id TEXT NOT NULL, submission_id TEXT NOT NULL,
      request_id TEXT NOT NULL, plan_id TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL,
      UNIQUE(plan_id, status)
    ) STRICT;
    CREATE INDEX context_attempts_scope_v6 ON context_attempts_v6(runtime_id, history_id, session_id, profile_id, submission_id, request_id);
    CREATE TABLE context_checkpoints_v6 (
      sequence INTEGER PRIMARY KEY, runtime_id TEXT NOT NULL, history_id TEXT NOT NULL,
      session_id TEXT NOT NULL, profile_id TEXT NOT NULL, plan_id TEXT NOT NULL UNIQUE,
      parent_id TEXT, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX context_checkpoints_scope_v6 ON context_checkpoints_v6(runtime_id, history_id, session_id, profile_id, sequence DESC);
    CREATE TABLE context_projections_v6 (
      projection_key TEXT PRIMARY KEY, checkpoint_id TEXT,
      FOREIGN KEY(checkpoint_id) REFERENCES context_checkpoints_v6(plan_id)
    ) STRICT;
  `);
}
