import { describe, expect, it, vi } from "vitest";
import { SessionImportFileNotFoundError } from "../src/core/agent-session-runtime.ts";
import {
  CommandHandlers,
  type CommandHandlersHost,
  getPathCommandArgument,
} from "../src/modes/interactive/command-handlers.ts";

type ImportHostMocks = {
  clearStatusIndicator: () => void;
  importFromJsonl: (inputPath: string, cwdOverride?: string) => Promise<{ cancelled: boolean }>;
  showError: (message: string) => void;
  showStatus: (message: string) => void;
  showExtensionConfirm: (title: string, message: string) => Promise<boolean>;
  handleFatalRuntimeError: (prefix: string, error: unknown) => Promise<never>;
  promptForMissingSessionCwd: (error: unknown) => Promise<string | undefined>;
};

function createHandlers(host: ImportHostMocks): CommandHandlers {
  return new CommandHandlers(host as unknown as CommandHandlersHost);
}

describe("CommandHandlers /import parsing", () => {
  it("strips quotes from /import path arguments", () => {
    expect(getPathCommandArgument('/import "path/to/session.jsonl"', "/import")).toBe(
      "path/to/session.jsonl",
    );
    expect(getPathCommandArgument('/import "path with spaces/session.jsonl"', "/import")).toBe(
      "path with spaces/session.jsonl",
    );
  });

  it("preserves apostrophes in unquoted /import path arguments", () => {
    expect(getPathCommandArgument("/import john's/session.jsonl", "/import")).toBe(
      "john's/session.jsonl",
    );
  });

  it("enforces command token boundaries", () => {
    expect(getPathCommandArgument("/important /tmp/session.jsonl", "/import")).toBe(undefined);
    expect(getPathCommandArgument("/exporter out.html", "/export")).toBe(undefined);
    expect(getPathCommandArgument("/import /tmp/session.jsonl", "/import")).toBe(
      "/tmp/session.jsonl",
    );
  });

  it("passes unquoted path to host.importFromJsonl", async () => {
    const importFromJsonl = vi.fn<
      (inputPath: string, cwdOverride?: string) => Promise<{ cancelled: boolean }>
    >(async () => ({ cancelled: false }));
    const showExtensionConfirm = vi.fn<(title: string, message: string) => Promise<boolean>>(
      async () => true,
    );
    const showStatus = vi.fn<(message: string) => void>();
    const showError = vi.fn<(message: string) => void>();

    const handlers = createHandlers({
      clearStatusIndicator: vi.fn<() => void>(),
      importFromJsonl,
      showError,
      showStatus,
      showExtensionConfirm,
      handleFatalRuntimeError: vi.fn<(prefix: string, error: unknown) => Promise<never>>(
        async () => {
          throw new Error("unexpected fatal error");
        },
      ),
      promptForMissingSessionCwd: vi.fn<(error: unknown) => Promise<string | undefined>>(
        async () => undefined,
      ),
    });

    await handlers.handleImportCommand('/import "path/to/session.jsonl"');

    expect(showExtensionConfirm).toHaveBeenCalledWith(
      "Import session",
      "Replace current session with path/to/session.jsonl?",
    );
    expect(importFromJsonl).toHaveBeenCalledWith("path/to/session.jsonl");
    expect(showError).not.toHaveBeenCalled();
    expect(showStatus).toHaveBeenCalledWith("Session imported from: path/to/session.jsonl");
  });

  it("passes unquoted apostrophe path to host.importFromJsonl unchanged", async () => {
    const importFromJsonl = vi.fn<
      (inputPath: string, cwdOverride?: string) => Promise<{ cancelled: boolean }>
    >(async () => ({ cancelled: false }));
    const showExtensionConfirm = vi.fn<(title: string, message: string) => Promise<boolean>>(
      async () => true,
    );
    const showStatus = vi.fn<(message: string) => void>();
    const showError = vi.fn<(message: string) => void>();

    const handlers = createHandlers({
      clearStatusIndicator: vi.fn<() => void>(),
      importFromJsonl,
      showError,
      showStatus,
      showExtensionConfirm,
      handleFatalRuntimeError: vi.fn<(prefix: string, error: unknown) => Promise<never>>(
        async () => {
          throw new Error("unexpected fatal error");
        },
      ),
      promptForMissingSessionCwd: vi.fn<(error: unknown) => Promise<string | undefined>>(
        async () => undefined,
      ),
    });

    await handlers.handleImportCommand("/import john's/session.jsonl");

    expect(importFromJsonl).toHaveBeenCalledWith("john's/session.jsonl");
    expect(showError).not.toHaveBeenCalled();
    expect(showStatus).toHaveBeenCalledWith("Session imported from: john's/session.jsonl");
  });

  it("shows a non-fatal error when /import path does not exist", async () => {
    const importFromJsonl = vi.fn<
      (inputPath: string, cwdOverride?: string) => Promise<{ cancelled: boolean }>
    >(async () => {
      throw new SessionImportFileNotFoundError("/tmp/missing-session.jsonl");
    });
    const showExtensionConfirm = vi.fn<(title: string, message: string) => Promise<boolean>>(
      async () => true,
    );
    const showStatus = vi.fn<(message: string) => void>();
    const showError = vi.fn<(message: string) => void>();
    const handleFatalRuntimeError = vi.fn<(prefix: string, error: unknown) => Promise<never>>(
      async () => {
        throw new Error("unexpected fatal error");
      },
    );

    const handlers = createHandlers({
      clearStatusIndicator: vi.fn<() => void>(),
      importFromJsonl,
      showError,
      showStatus,
      showExtensionConfirm,
      handleFatalRuntimeError,
      promptForMissingSessionCwd: vi.fn<(error: unknown) => Promise<string | undefined>>(
        async () => undefined,
      ),
    });

    await handlers.handleImportCommand("/import /tmp/missing-session.jsonl");

    expect(showError).toHaveBeenCalledWith(
      "Failed to import session: File not found: /tmp/missing-session.jsonl",
    );
    expect(showStatus).not.toHaveBeenCalled();
    expect(handleFatalRuntimeError).not.toHaveBeenCalled();
  });
});
