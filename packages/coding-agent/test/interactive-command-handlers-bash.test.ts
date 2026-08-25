import { Loader, type LoaderScheduler, type TUI } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import type { AgentSession } from "../src/core/agent-session.ts";
import type { BashResult } from "../src/core/bash-executor.ts";
import {
  CommandHandlers,
  type CommandHandlersHost,
} from "../src/modes/interactive/command-handlers.ts";
import { TranscriptComponent } from "../src/modes/interactive/components/transcript.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

type Timer = ReturnType<typeof setInterval>;

class FakeScheduler implements LoaderScheduler {
  private readonly callbacks = new Map<Timer, () => void>();

  setInterval(callback: () => void, _periodMs: number): Timer {
    const timer = {} as Timer;
    this.callbacks.set(timer, callback);
    return timer;
  }

  clearInterval(timer: Timer): void {
    this.callbacks.delete(timer);
  }

  tick(): void {
    for (const callback of this.callbacks.values()) callback();
  }

  get count(): number {
    return this.callbacks.size;
  }
}

function successResult(output: string): BashResult {
  return { output, exitCode: 0, cancelled: false, truncated: false };
}

describe("CommandHandlers bash transcript", () => {
  it("keeps a running shell row animated and bordered until completion", async () => {
    initTheme("dark");
    const scheduler = new FakeScheduler();
    Loader.setDefaultMotion({ periodMs: 80, scheduler });

    let resolveExecution: ((result: BashResult) => void) | undefined;
    let onChunk: ((chunk: string) => void) | undefined;
    const executeBash = vi.fn<
      (command: string, callback?: (chunk: string) => void) => Promise<BashResult>
    >(async (_command: string, callback?: (chunk: string) => void): Promise<BashResult> => {
      onChunk = callback;
      return new Promise<BashResult>((resolve) => {
        resolveExecution = resolve;
      });
    });
    const session = {
      isStreaming: false,
      extensionRunner: { emitUserBash: async () => undefined },
      executeBash,
      recordBashResult:
        vi.fn<
          (command: string, result: BashResult, options: { excludeFromContext?: boolean }) => void
        >(),
    } as unknown as AgentSession;
    const transcript = new TranscriptComponent();
    const host = {
      ui: { requestRender: vi.fn<() => void>() } as unknown as TUI,
      session: () => session,
      sessionManager: () => ({ getCwd: () => "/tmp/sypi-test" }),
      chat: () => transcript,
      showError: vi.fn<(message: string) => void>(),
    } as unknown as CommandHandlersHost;

    try {
      const running = new CommandHandlers(host).handleBashCommand("printf hi");
      await Promise.resolve();
      await Promise.resolve();

      const renderViewport = (): string => transcript.renderViewport(80, 24).join("\n");

      expect(executeBash).toHaveBeenCalledOnce();
      expect(transcript.snapshot()[0]?.state).toBe("live");
      const initial = renderViewport();
      expect(initial).toContain("$ printf hi");
      expect(initial).toContain("─");

      scheduler.tick();
      const animated = renderViewport();
      expect(animated).not.toBe(initial);

      if (onChunk === undefined || resolveExecution === undefined) {
        throw new Error("shell execution did not expose its completion hooks");
      }
      onChunk("hello\n");
      expect(renderViewport()).toContain("hello");
      resolveExecution(successResult("hello\n"));
      await running;

      expect(transcript.snapshot()[0]?.state).toBe("final");
      expect(scheduler.count).toBe(0);
    } finally {
      Loader.setDefaultMotion(undefined);
    }
  });
});
