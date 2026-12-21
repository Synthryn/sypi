import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import type { Configuration } from "./config.ts";
import { format, promptLine, toneOf, type Links } from "./links.ts";
import type { Status } from "./status.ts";

type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };
const UNCHANGED: Outcome = { status: "unchanged" };

/**
 * The request hooks, which never refuse or fail a request. When a message comes in, the status
 * line shows the issue that session is linked to; on each model request the linked issue is noted
 * as one instruction line.
 */
export class Hooks {
  constructor(
    private readonly links: Links,
    private readonly status: Status,
    private readonly settings: (
      occurrenceId: string,
      scope: PluginHostScope,
    ) => Promise<Configuration | null>,
  ) {}

  async handle(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    try {
      const config = await this.settings(occurrenceId, input.scope);
      if (!config) return UNCHANGED;
      const link = this.links.get(input.scope.sessionId);
      if (input.phase === "message.before_request")
        await this.status.show(
          occurrenceId,
          input.scope,
          config.statusSegment && link ? format(config.segmentFormat, link) : "",
          link ? toneOf(config, link.stateType) : "neutral",
        );
      else if (input.phase === "model.before_request" && link && config.linkInPrompt)
        return input.instructions.length >= 128
          ? UNCHANGED
          : {
              status: "replaced",
              value: { instructions: [...input.instructions, promptLine(link)] },
            };
    } catch (error) {
      process.stderr.write(`linear: hook: ${String(error).slice(0, 300)}\n`);
    }
    return UNCHANGED;
  }
}
