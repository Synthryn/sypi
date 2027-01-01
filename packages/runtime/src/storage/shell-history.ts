import { SUBMISSION_RECOVERY_SQL } from "./journal/recovery-sql.ts";

const SHELL_HISTORY = "user-shell:";

/** A `!` command is journaled apart from the chat; its history id is what ties it to the chat. */
export const shellHistoryId = (sessionId: string): string => `${SHELL_HISTORY}${sessionId}`;

/** Whether admission `s` is that of a `!` command run in the private session of home row `h`. */
export const PRIVATE_COMMAND = `json_extract(h.state_json, '$.private') = 1
  AND s.runtime_id = h.runtime_id AND s.history_id = '${SHELL_HISTORY}' || h.session_id`;

const upTo = (row: string) => `(length(${row}.admission_sequence), ${row}.admission_sequence)`;

/**
 * The private sessions that hold no message but ran `!` commands, each with its latest command, as
 * `[...cut, runtime, history, ...cut]`; `cut` is the length and value of a sequence.
 */
export const COMMAND_SESSIONS = `SELECT h.session_id, submission.submission_id,
    submission.admission_sequence, h.home_profile_id AS profile_id, ${SUBMISSION_RECOVERY_SQL} AS recovery
  FROM session_home_v2 h JOIN journal_submissions AS submission
    ON submission.rowid = (SELECT s.rowid FROM journal_submissions s
      WHERE ${PRIVATE_COMMAND} AND ${upTo("s")} <= (?, ?)
      ORDER BY length(s.admission_sequence) DESC, s.admission_sequence DESC LIMIT 1)
  WHERE h.runtime_id = ? AND h.history_id = ?
    AND NOT EXISTS (SELECT 1 FROM journal_submissions own WHERE own.runtime_id = h.runtime_id
      AND own.history_id = h.history_id AND own.session_id = h.session_id AND ${upTo("own")} <= (?, ?))`;

/**
 * Commands that were running when their process died. Nothing can still be running when the journal
 * is opened, so their missing result must not keep the session from being deleted for good.
 */
export const CLOSE_CUT_OFF_COMMANDS = `UPDATE conversation_submissions_v1 AS turn SET completed = 1
  WHERE completed = 0 AND history_id GLOB '${SHELL_HISTORY}*'
  AND EXISTS (SELECT 1 FROM journal_effects e WHERE e.runtime_id = turn.runtime_id
    AND e.history_id = turn.history_id AND e.session_id = turn.session_id AND e.client_id = turn.client_id
    AND e.submission_id = turn.submission_id AND e.result_sequence IS NULL)`;
