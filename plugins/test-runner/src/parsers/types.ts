export interface ParseInput {
  /** The workspace's real path. */
  readonly root: string;
  readonly stdout: string;
  readonly stderr: string;
  /** What the report file the runner was asked to write holds ("" when it wrote none). */
  readonly report: string;
}
