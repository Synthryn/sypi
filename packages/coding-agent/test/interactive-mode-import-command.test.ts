import type { Component, TUI } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionImportFileNotFoundError } from "../src/core/agent-session-runtime.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type { OverlayComponent, OverlayFactory, OverlayHost } from "../src/core/tui/overlay.ts";
import {
  CommandHandlers,
  type CommandHandlersHost,
} from "../src/modes/interactive/command-handlers.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";

class RecordingOverlayHost {
  private readonly mounted: OverlayComponent[] = [];
  private readonly waiters: Array<(component: OverlayComponent) => void> = [];
  private nextIndex = 0;

  custom<T>(factory: OverlayFactory<T>): Promise<T> {
    return new Promise<T>((resolve) => {
      void (async () => {
        const component = await factory(
          { requestRender: () => {} } as TUI,
          theme,
          KeybindingsManager.create(),
          resolve,
        );
        this.mounted.push(component);
        this.waiters.shift()?.(component);
      })();
    });
  }

  next(): Promise<OverlayComponent> {
    const mounted = this.mounted[this.nextIndex];
    if (mounted !== undefined) {
      this.nextIndex += 1;
      return Promise.resolve(mounted);
    }
    return new Promise<OverlayComponent>((resolve) => {
      this.waiters.push((component) => {
        this.nextIndex += 1;
        resolve(component);
      });
    });
  }
}

interface SessionMocks {
  exportToHtml: (outputPath?: string) => Promise<string>;
  exportToJsonl: (outputPath?: string) => string;
}

interface SessionHarness {
  handlers: CommandHandlers;
  overlay: RecordingOverlayHost;
  importFromJsonl: ReturnType<typeof vi.fn>;
  showError: ReturnType<typeof vi.fn>;
  showStatus: ReturnType<typeof vi.fn>;
  showExtensionConfirm: ReturnType<typeof vi.fn>;
  session: SessionMocks;
}

function harness(
  importFromJsonl: (inputPath: string) => Promise<{ cancelled: boolean }> = async () => ({
    cancelled: false,
  }),
): SessionHarness {
  const overlay = new RecordingOverlayHost();
  const importMock = vi.fn<(inputPath: string) => Promise<{ cancelled: boolean }>>(importFromJsonl);
  const showError = vi.fn<(message: string) => void>();
  const showStatus = vi.fn<(message: string) => void>();
  const showExtensionConfirm = vi.fn<(title: string, message: string) => Promise<boolean>>(
    async () => true,
  );
  const session: SessionMocks = {
    exportToHtml: vi.fn<(outputPath?: string) => Promise<string>>(async () => "/tmp/session.html"),
    exportToJsonl: vi.fn<(outputPath?: string) => string>(() => "/tmp/session.jsonl"),
  };
  const host = {
    ui: {
      terminal: { columns: 80, rows: 24 },
      requestRender: () => {},
    },
    session: () => ({
      ...session,
      modelRuntime: {},
      getSessionStats: () => ({
        sessionFile: "/tmp/current.jsonl",
        sessionId: "session-id",
        totalMessages: 3,
        userMessages: 1,
        assistantMessages: 2,
        toolCalls: 1,
        toolResults: 1,
        tokens: { input: 100, output: 20, cacheRead: 50, cacheWrite: 0, total: 170 },
        cost: 0.125,
      }),
    }),
    sessionManager: () => ({
      getSessionName: () => "demo",
      getEntries: () => [],
    }),
    overlay: () => overlay as unknown as OverlayHost,
    chat: () => ({ addChild: (_child: Component) => {} }),
    showStatus,
    showError,
    showWarning: vi.fn<(message: string) => void>(),
    clearStatusIndicator: vi.fn<() => void>(),
    showExtensionConfirm,
    showExtensionNotify: vi.fn<(message: string, type?: "info" | "warning" | "error") => void>(),
    promptForMissingSessionCwd: vi.fn<(error: unknown) => Promise<string | undefined>>(
      async () => undefined,
    ),
    handleFatalRuntimeError: vi.fn<(prefix: string, error: unknown) => Promise<never>>(
      async (_prefix, error) => {
        throw error;
      },
    ),
    importFromJsonl: importMock,
    newSession: vi.fn<() => Promise<{ cancelled: boolean }>>(async () => ({ cancelled: false })),
    resetSessionSlate: vi.fn<() => void>(),
    mountPendingBash: vi.fn<(component: unknown) => void>(),
  };
  return {
    handlers: new CommandHandlers(host as unknown as CommandHandlersHost),
    overlay,
    importFromJsonl: importMock,
    showError,
    showStatus,
    showExtensionConfirm,
    session,
  };
}

function type(component: OverlayComponent, value: string): void {
  for (const character of value) component.handleInput?.(character);
}

async function chooseImport(
  handlers: CommandHandlers,
  overlay: RecordingOverlayHost,
  inputPath: string,
): Promise<void> {
  const done = handlers.handleSessionCommand();
  const board = await overlay.next();
  board.handleInput?.("\x1b[B");
  board.handleInput?.("\r");
  const input = await overlay.next();
  type(input, inputPath);
  input.handleInput?.("\r");
  await done;
}

describe("CommandHandlers /session", () => {
  beforeEach(() => initTheme("dark"));

  it("shows normal stats with export and import actions", async () => {
    const { handlers, overlay } = harness();
    const done = handlers.handleSessionCommand();
    const board = await overlay.next();
    const rendered = board.render(80).join("\n");

    expect(rendered).toContain("session");
    expect(rendered).toContain("messages");
    expect(rendered).toContain("tokens");
    expect(rendered).toContain("export");
    expect(rendered).toContain("import");
    board.handleInput?.("\x1b[6~");
    expect(board.render(80).join("\n")).toContain("cost");
    board.handleInput?.("\x1b");
    await done;
  });

  it("exports from the board without a slash-command argument", async () => {
    const current = harness();
    const done = current.handlers.handleSessionCommand();
    const board = await current.overlay.next();
    board.handleInput?.("\r");
    const input = await current.overlay.next();
    input.handleInput?.("\r");
    await done;

    expect(current.session.exportToHtml).toHaveBeenCalledWith(undefined);
    expect(current.showStatus).toHaveBeenCalledWith("session exported to: /tmp/session.html");
  });

  it("exports a raw JSONL path entered inside the board", async () => {
    const current = harness();
    const done = current.handlers.handleSessionCommand();
    const board = await current.overlay.next();
    board.handleInput?.("\r");
    const input = await current.overlay.next();
    type(input, "path with spaces/backup.jsonl");
    input.handleInput?.("\r");
    await done;

    expect(current.session.exportToJsonl).toHaveBeenCalledWith("path with spaces/backup.jsonl");
    expect(current.session.exportToHtml).not.toHaveBeenCalled();
    expect(current.showStatus).toHaveBeenCalledWith("session exported to: /tmp/session.jsonl");
  });

  it("imports paths with spaces from the board input", async () => {
    const current = harness();
    await chooseImport(current.handlers, current.overlay, "path with spaces/session.jsonl");

    expect(current.showExtensionConfirm).toHaveBeenCalledWith(
      "import session",
      "replace current session with path with spaces/session.jsonl?",
    );
    expect(current.importFromJsonl).toHaveBeenCalledWith("path with spaces/session.jsonl");
    expect(current.showError).not.toHaveBeenCalled();
    expect(current.showStatus).toHaveBeenCalledWith(
      "session imported from: path with spaces/session.jsonl",
    );
  });

  it("keeps an empty import prompt open with an actionable message", async () => {
    const current = harness();
    const done = current.handlers.handleSessionCommand();
    const board = await current.overlay.next();
    board.handleInput?.("\x1b[B");
    board.handleInput?.("\r");
    const input = await current.overlay.next();
    input.handleInput?.("\r");

    expect(input.render(60).join("\n")).toContain("session: enter a JSONL file");
    expect(current.importFromJsonl).not.toHaveBeenCalled();
    input.handleInput?.("\x1b");
    await done;
  });

  it("shows a non-fatal error when the selected import path does not exist", async () => {
    const current = harness(async () => {
      throw new SessionImportFileNotFoundError("/tmp/missing-session.jsonl");
    });
    await chooseImport(current.handlers, current.overlay, "/tmp/missing-session.jsonl");

    expect(current.showError).toHaveBeenCalledWith(
      "failed to import session: File not found: /tmp/missing-session.jsonl",
    );
    expect(current.showStatus).not.toHaveBeenCalled();
  });
});
