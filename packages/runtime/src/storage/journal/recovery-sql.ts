/**
 * How far a `submission` row got. In a file without imports, since other files build their statements
 * from it while they load.
 */
export const SUBMISSION_RECOVERY_SQL = `CASE
  WHEN NOT EXISTS (
    SELECT 1 FROM journal_effects AS effect
    WHERE effect.runtime_id = submission.runtime_id
      AND effect.history_id = submission.history_id
      AND effect.session_id = submission.session_id
      AND effect.client_id = submission.client_id
      AND effect.submission_id = submission.submission_id
  ) THEN 'pending'
  WHEN EXISTS (
    SELECT 1 FROM journal_effects AS effect
    WHERE effect.runtime_id = submission.runtime_id
      AND effect.history_id = submission.history_id
      AND effect.session_id = submission.session_id
      AND effect.client_id = submission.client_id
      AND effect.submission_id = submission.submission_id
      AND effect.outcome IS NULL
  ) THEN 'outcome-unknown'
  WHEN NOT EXISTS (
    SELECT 1 FROM journal_effects AS effect
    WHERE effect.runtime_id = submission.runtime_id
      AND effect.history_id = submission.history_id
      AND effect.session_id = submission.session_id
      AND effect.client_id = submission.client_id
      AND effect.submission_id = submission.submission_id
      AND effect.outcome <> 'completed'
  ) THEN 'completed'
  ELSE 'terminal'
END`;
