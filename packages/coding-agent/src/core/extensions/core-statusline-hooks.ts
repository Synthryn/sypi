/**
 * The package-owned interactive HUD is bound directly to the runner instead
 * of registering as an extension, so its lifecycle hooks need their own thin
 * dispatcher rather than the per-extension handler loop `emit()` runs for
 * everything else. Split out of runner.ts, whose oversize-advisory ceiling
 * in scripts/check-boundaries-allowlist.json only ever moves down.
 */
import type { ExtensionContext, MessageEndEvent } from "./types.ts";
import type { RunnerEmitEvent } from "./runner.ts";
import type { StatuslineLiveHooks } from "../statusline-live-hooks.ts";

/** Dispatches the core statusline's lifecycle hooks, reporting a throw or
 *  rejection through the caller-supplied sink instead of letting it escape. */
export class CoreStatuslineHooks {
  private hooks: StatuslineLiveHooks | undefined;
  private readonly reportFailure: (eventType: string, error: unknown) => void;

  constructor(reportFailure: (eventType: string, error: unknown) => void) {
    this.reportFailure = reportFailure;
  }

  set(hooks: StatuslineLiveHooks | undefined): void {
    this.hooks = hooks;
  }

  /** Whether a HUD is bound — `hasHandlers()` treats that like a registered handler. */
  get bound(): boolean {
    return this.hooks !== undefined;
  }

  /** Fire-and-forget: the body still runs synchronously, but the caller does
   *  not wait on it and a throw or rejection is still reported. */
  fire(eventType: string, run: () => Promise<void> | void): void {
    void this.settle(eventType, run);
  }

  /** Run a hook that must finish before the caller continues, reporting a
   *  throw or rejection instead of letting it escape. */
  async settle(eventType: string, run: () => Promise<void> | void): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.reportFailure(eventType, error);
    }
  }

  /** The generic emit() path: every lifecycle event except message_end, which
   *  carries a possibly-rewritten message and so keeps its own entry point. */
  async dispatch(event: RunnerEmitEvent, context: ExtensionContext): Promise<void> {
    const hooks = this.hooks;
    if (hooks === undefined) return;
    switch (event.type) {
      case "session_start":
        return this.settle(event.type, () => hooks.sessionStart(event, context));
      case "session_shutdown":
        return this.fire(event.type, () => hooks.sessionShutdown(event, context));
      case "agent_start":
        return this.fire(event.type, () => hooks.agentStart(event, context));
      case "turn_start":
        return this.fire(event.type, () => hooks.turnStart(event, context));
      case "message_start":
        return this.fire(event.type, () => hooks.messageStart(event, context));
      case "message_update":
        return this.fire(event.type, () => hooks.messageUpdate(event, context));
      case "tool_execution_start":
        return this.fire(event.type, () => hooks.toolExecutionStart(event, context));
      case "tool_execution_end":
        return this.fire(event.type, () => hooks.toolExecutionEnd(event, context));
      case "turn_end":
        return this.settle(event.type, () => hooks.turnEnd(event, context));
      case "model_select":
        return this.settle(event.type, () => hooks.modelSelect(event, context));
      case "thinking_level_select":
        return this.fire(event.type, () => hooks.thinkingLevelSelect(event, context));
      default:
        return;
    }
  }

  /** emitMessageEnd()'s own entry point: message_end is excluded from
   *  {@link dispatch} because emit() never carries it. */
  messageEnd(event: MessageEndEvent, context: ExtensionContext): void {
    const hooks = this.hooks;
    if (hooks === undefined) return;
    this.fire(event.type, () => hooks.messageEnd(event, context));
  }
}
