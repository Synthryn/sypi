/** One saved turn: its prompt and the tool calls (name and input) that finished in it. */
export interface SavedTurn {
  /** The admission the turn's stored messages are filed under. */
  readonly submissionId: string;
  readonly prompt: string;
  /** Whether the turn got any reply; a prompt stopped before one is not counted as a turn. */
  readonly answered: boolean;
  readonly tools: readonly { readonly tool: string; readonly input: string }[];
}

export interface TurnsControl {
  /** What each saved turn of a session asked and the tool calls that finished in it, oldest first; absent when the runtime cannot page them. */
  readonly turns?: (sessionId: string) => Promise<readonly SavedTurn[]>;
}
