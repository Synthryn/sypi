import type { PluginHostInstance, PluginHostJson, PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Computer } from "./computer.ts";
import { READ_TOOL, CONTROL_TOOL } from "./declarations.ts";
import type { Host } from "./host.ts";
import type { Publisher } from "./publish.ts";

/** The two tools. The cancel the person already has (plugin.cancel) is the hard stop: `signal` kills the running program and drops the queue. */
export class Consumer {
  constructor(
    private readonly host: Host,
    private readonly computer: Computer,
    private readonly publisher: Publisher,
  ) {}

  get instance(): PluginHostInstance {
    return this.host.instance;
  }

  async invoke(
    handler: string,
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
    signal: AbortSignal,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    // The visible indicator: one status line in the session panel while an action runs.
    const status = async (text: string | undefined) => {
      if (!config.indicator) return;
      await this.publisher.panel(occurrenceId, scope, {
        title: "Computer use",
        text: text === undefined ? "Idle." : `Running: ${text}. Cancel the run to stop.`,
      });
    };
    const args = (input ?? {}) as Record<string, unknown>;
    if (handler === CONTROL_TOOL)
      return { ...(await this.computer.control(args, config, signal, status)) };
    if (handler === READ_TOOL) {
      await status(
        `read ${typeof args["action"] === "string" ? args["action"].slice(0, 24) : "screen"}`,
      ).catch(() => undefined);
      const answer = await this.computer.read(args, config, signal);
      await status(undefined).catch(() => undefined);
      return { ...answer };
    }
    throw new Error(`Unknown tool ${handler}`);
  }
}
