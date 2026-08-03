import { describe, expect, it, vi } from "vitest";
import {
  registerStatuslineLiveHooks,
  type StatuslineLiveHooks,
} from "../src/core/statusline-live-hooks.ts";
import type { ExtensionAPI, ExtensionContext } from "../src/core/extensions/types.ts";

describe("registerStatuslineLiveHooks", () => {
  it("registers the HUD lifecycle in its stable event order", () => {
    const names: string[] = [];
    const api = {
      on: (name: string): void => {
        names.push(name);
      },
    } as unknown as ExtensionAPI;
    const hook = vi.fn<(event: unknown, context: ExtensionContext) => Promise<void> | void>();
    const hooks: StatuslineLiveHooks = {
      sessionStart: hook,
      sessionShutdown: hook,
      agentStart: hook,
      turnStart: hook,
      messageStart: hook,
      messageEnd: hook,
      messageUpdate: hook,
      toolExecutionStart: hook,
      toolExecutionEnd: hook,
      turnEnd: hook,
      modelSelect: hook,
      thinkingLevelSelect: hook,
    };

    registerStatuslineLiveHooks(api, hooks);

    expect(names).toEqual([
      "session_start",
      "session_shutdown",
      "agent_start",
      "turn_start",
      "message_start",
      "message_end",
      "message_update",
      "tool_execution_start",
      "tool_execution_end",
      "turn_end",
      "model_select",
      "thinking_level_select",
    ]);
  });
});
