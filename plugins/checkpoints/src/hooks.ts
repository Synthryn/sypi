import type { PluginTransformInput } from "sypi/sdk/hooks";
import type { Checkpoints } from "./checkpoints.ts";
import type { Configuration } from "./config.ts";

/** Setting resolved by the caller for the occurrence that runs the hook (cached per configuration revision). */
export type Settings = (
  occurrenceId: string,
  scope: PluginTransformInput["scope"],
) => Promise<Configuration>;

export type Outcome = { readonly status: "unchanged" };
const UNCHANGED: Outcome = { status: "unchanged" };
const LABEL_CHARS = 100;

/**
 * The request hooks. They never change or refuse anything and never fail a request: the one thing
 * they do is keep a file's bytes just before the agent edits or writes it, and read the result
 * once the change is done (the next request, or the next batch of tool calls).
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
      process.stderr.write(`checkpoints: ${String(error).slice(0, 300)}\n`);
    }
    return UNCHANGED;
  }
}
