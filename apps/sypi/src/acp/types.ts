import type { McpPassthrough } from "./mcp.ts";
import type { HeadlessEvent } from "../headless/watch.ts";

export interface AcpOptions {
  /** The real path of the directory the runtime works in; every session works there. */
  readonly workspace: string;
  readonly model: string | undefined;
  readonly profile: string | undefined;
  readonly thoughts: boolean;
  readonly editorFiles: boolean;
  readonly editorWrites: boolean;
  readonly askQuestions: boolean;
  readonly mcpPassthrough: McpPassthrough;
  readonly version: string;
}

export interface Turn {
  readonly sessionId: string;
  /** The `session/prompt` request, which `$/cancel_request` names. */
  readonly requestId: number | string;
  cancelled: boolean;
  /** Aborted with `cancelled`, for a wait that must end at once. */
  readonly abort: AbortController;
  readonly finish: (done: Extract<HeadlessEvent, { type: "done" }>) => void;
}
