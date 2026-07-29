/**
 * sypi-tracker/backend: the backend seam of the issue-tracker domain. One
 * interface covering the six tracker-shaped ops; every implementation takes
 * an injected exec so its suite runs offline. The roster of rows lives in
 * index.ts; adding a backend is one module plus one row — see README.md.
 */

/** A tracker failure whose message is already a user-facing remedy line. */
export class TrackerError extends Error {}

/** Result of one spawned CLI process, normalized away from Pi's ExecResult. */
export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Injected process runner (argv, never a shell string). The one test seam. */
export type TrackerExec = (
  command: string,
  args: readonly string[],
  signal: AbortSignal | undefined,
) => Promise<RunResult>;

/** What every backend factory receives: the runner plus non-secret targeting. */
export interface BackendDeps {
  exec: TrackerExec;
  /** Repository/project the backend targets when set; format is backend-defined. */
  repo?: string;
}

export interface IssueCreate {
  title: string;
  body?: string;
}

export interface IssuePatch {
  title?: string;
  body?: string;
}

/**
 * One tracker implementation: six ops, each returning compact bounded text
 * (never raw JSON) and throwing {@link TrackerError} with a remedy on failure.
 */
export interface TrackerBackend {
  /** The roster name `tracker.backend` selects. */
  readonly name: string;
  search(query: string, limit: number, signal?: AbortSignal): Promise<string>;
  getIssue(id: string, signal?: AbortSignal): Promise<string>;
  createIssue(input: IssueCreate, signal?: AbortSignal): Promise<string>;
  updateIssue(id: string, patch: IssuePatch, signal?: AbortSignal): Promise<string>;
  transition(id: string, state: string, signal?: AbortSignal): Promise<string>;
  comment(id: string, body: string, signal?: AbortSignal): Promise<string>;
}

/** A roster row: deps in, backend out. */
export type BackendFactory = (deps: BackendDeps) => TrackerBackend;

/** Hard ceiling on any op's returned text: a surprising payload is clipped, never dumped. */
export const MAX_RESULT_CHARS = 16_000;

export function boundText(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n... (truncated)`;
}
