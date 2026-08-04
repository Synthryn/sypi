/**
 * Pluggable operations for the bash tool. Override these to delegate command
 * execution to remote systems (for example SSH).
 */
export interface BashOperations {
  /**
   * Execute a command and stream output.
   * @param command The command to execute
   * @param cwd Working directory
   * @param options Execution options
   * @returns Promise resolving to exit code (null if killed)
   */
  exec: (
    command: string,
    cwd: string,
    options: {
      onData: (data: Buffer) => void;
      signal?: AbortSignal | undefined;
      timeout?: number | undefined;
      env?: NodeJS.ProcessEnv | undefined;
    },
  ) => Promise<{
    exitCode: number | null;
  }>;
}
/**
 * Create bash operations using the local shell. `detached` puts the child in
 * its own process group so an abort or timeout can kill the whole tree.
 */
export declare function createLocalBashOperations(options?: {
  shellPath?: string | undefined;
}): BashOperations;
