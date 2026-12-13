import type { McpPassthrough } from "./mcp.ts";
import type { HeadlessEvent } from "../headless/watch.ts";

/** What `sypi --acp` was started with. */
export interface AcpOptions {
  /** The real path of the directory the runtime works in; every session works there. */
  readonly workspace: string;
  readonly model: string | undefined;
  readonly profile: string | undefined;
  /** `acp.thoughts`. */
  readonly thoughts: boolean;
  /** `acp.editorFiles`. */
  readonly editorFiles: boolean;
  /** `acp.editorWrites`. */
  readonly editorWrites: boolean;
  /** `acp.askQuestions`. */
  readonly askQuestions: boolean;
  /** `acp.mcpPassthrough`. */
  readonly mcpPassthrough: McpPassthrough;
  readonly version: string;
}

export interface Turn {
  readonly sessionId: string;
  cancelled: boolean;
  readonly finish: (done: Extract<HeadlessEvent, { type: "done" }>) => void;
}
