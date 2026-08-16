/** Dispatches the core local telemetry lifecycle without adding an extension. */
import type { LocalTelemetryLiveHooks } from "../local-telemetry.ts";
import type { ExtensionContext } from "./types.ts";
import type { RunnerEmitEvent } from "./runner.ts";

export class CoreLocalTelemetryHooks {
  private hooks: LocalTelemetryLiveHooks | undefined;
  private readonly reportFailure: (eventType: string, error: unknown) => void;

  constructor(reportFailure: (eventType: string, error: unknown) => void) {
    this.reportFailure = reportFailure;
  }

  set(hooks: LocalTelemetryLiveHooks | undefined): void {
    this.hooks = hooks;
  }

  get bound(): boolean {
    return this.hooks !== undefined;
  }

  async dispatch(event: RunnerEmitEvent, context: ExtensionContext): Promise<void> {
    const hooks = this.hooks;
    if (hooks === undefined) return;
    try {
      switch (event.type) {
        case "session_start":
          await hooks.sessionStart(event, context);
          return;
        case "session_shutdown":
          await hooks.sessionShutdown(event, context);
          return;
        case "agent_start":
          await hooks.agentStart(event, context);
          return;
        case "agent_settled":
          await hooks.agentSettled(event, context);
          return;
        case "turn_start":
          await hooks.turnStart(event, context);
          return;
        case "turn_end":
          await hooks.turnEnd(event, context);
          return;
        case "tool_execution_start":
          await hooks.toolExecutionStart(event, context);
          return;
        case "tool_execution_end":
          await hooks.toolExecutionEnd(event, context);
          return;
        case "after_provider_response":
          await hooks.afterProviderResponse(event, context);
          return;
        default:
          return;
      }
    } catch (error) {
      this.reportFailure(event.type, error);
    }
  }

  async beforeProviderRequest(): Promise<void> {
    const hooks = this.hooks;
    if (hooks === undefined) return;
    try {
      hooks.beforeProviderRequest();
    } catch (error) {
      this.reportFailure("before_provider_request", error);
    }
  }
}
