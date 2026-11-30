import type { PluginTransformInput } from "sypi/sdk/hooks";
import type { Checkpoints } from "./checkpoints.ts";
import type { Configuration } from "./config.ts";

/** Setting resolved by the caller for the occurrence that runs the hook (cached per configuration revision). */
export type Settings = (
  occurrenceId: string,
  scope: PluginTransformInput["scope"],
) => Promise<Configuration>;

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "refused"; readonly reason: "policy"; readonly message: string };
const UNCHANGED: Outcome = { status: "unchanged" };
const LABEL_CHARS = 100;

/**
 * The request hooks. They keep a file's bytes just before the agent edits or writes it, and read
 * the result once the change is done (the next request, or the next batch of tool calls). When the
 * bytes cannot be kept the edit or write is refused: an edit with no checkpoint has no undo. Every
 * other failure is reported on stderr and leaves the request unchanged.
 */
export class Hooks {
  private readonly prompts = new Map<string, string>();
  constructor(
    private readonly checkpoints: Checkpoints,
    private readonly settings: Settings,
  ) {}

  async handle(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    try {
      const { scope } = input;
      const config = await this.settings(occurrenceId, scope);
      if (!config.enabled) return UNCHANGED;
      if (input.phase === "message.before_request") {
        const said = input.messages.findLast((message) => message.role === "user")?.text ?? "";
        this.prompts.set(scope.sessionId, said.replace(/\s+/gu, " ").trim().slice(0, LABEL_CHARS));
      } else if (input.phase === "model.before_request") {
        this.checkpoints.settle(scope.sessionId, config);
      } else if (input.phase === "tool.before_effect") {
        this.checkpoints.settle(scope.sessionId, config, input.batchId);
        const { tool } = input;
        if (tool.kind === "edit" || tool.kind === "write")
          this.checkpoints.record(
            scope.sessionId,
            {
              id: scope.runId,
              label: config.rememberPrompts ? (this.prompts.get(scope.sessionId) ?? "") : "",
            },
            tool.path,
            input.batchId,
            config,
          );
      }
    } catch (error) {
      const why = String(error).slice(0, 300);
      process.stderr.write(`checkpoints: ${why}\n`);
      if (
        input.phase === "tool.before_effect" &&
        (input.tool.kind === "edit" || input.tool.kind === "write")
      )
        return {
          status: "refused",
          reason: "policy",
          message: `Checkpoints could not keep this file's bytes (${why.slice(0, 120)}), so the change is refused`,
        };
    }
    return UNCHANGED;
  }
}
