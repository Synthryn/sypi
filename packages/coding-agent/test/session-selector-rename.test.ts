import { setKeybindings } from "@synthryn/sypi-tui";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type { SessionInfo } from "../src/core/session-manager.ts";
import { SessionSelectorComponent } from "../src/modes/interactive/components/session-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

async function flushPromises(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

function makeSession(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
  return {
    path: overrides.path ?? `/tmp/${overrides.id}.jsonl`,
    id: overrides.id,
    cwd: overrides.cwd ?? "",
    name: overrides.name,
    created: overrides.created ?? new Date(0),
    modified: overrides.modified ?? new Date(0),
    messageCount: overrides.messageCount ?? 1,
    firstMessage: overrides.firstMessage ?? "hello",
    allMessagesText: overrides.allMessagesText ?? "hello",
  };
}

// Kitty keyboard protocol encoding for Ctrl+R
const CTRL_R = "\x1b[114;5u";

describe("session selector rename", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    // Ensure test isolation: keybindings are a global singleton
    setKeybindings(new KeybindingsManager());
  });

  it("shows rename hint in interactive /resume picker configuration", async () => {
    const sessions = [makeSession({ id: "a" })];
    const keybindings = new KeybindingsManager();
    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { showRenameHint: true, keybindings },
    );
    await flushPromises();

    const output = selector.render(120).join("\n");
    expect(output).toContain("ctrl+r");
    expect(output).toContain("rename");
  });

  it("does not show rename hint in --resume picker configuration", async () => {
    const sessions = [makeSession({ id: "a" })];
    const keybindings = new KeybindingsManager();
    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { showRenameHint: false, keybindings },
    );
    await flushPromises();

    const output = selector.render(120).join("\n");
    expect(output).not.toContain("ctrl+r");
    expect(output).not.toContain("rename");
  });

  it("enters rename mode on Ctrl+R and submits with Enter", async () => {
    const sessions = [makeSession({ id: "a", name: "Old" })];
    const renameSession = vi.fn<
      (sessionPath: string, currentName: string | undefined) => Promise<void>
    >(async () => {});

    const keybindings = new KeybindingsManager();
    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { renameSession, showRenameHint: true, keybindings },
    );
    await flushPromises();

    selector.getSessionList().handleInput(CTRL_R);
    await flushPromises();

    // Rename mode layout
    const output = selector.render(120).join("\n");
    expect(output).toContain("rename session");
    expect(output).toContain("enter a session name");
    expect(output).toContain("Old");
    expect(output).not.toContain("resume session");

    // Type and submit
    selector.handleInput("X");
    selector.handleInput("\r");
    await flushPromises();

    expect(renameSession).toHaveBeenCalledTimes(1);
    const firstSession = sessions[0];
    if (firstSession === undefined) throw new Error("expected at least one session");
    expect(renameSession).toHaveBeenCalledWith(firstSession.path, "XOld");
  });

  it("returns to the list with an error status when rename fails", async () => {
    const sessions = [makeSession({ id: "a", name: "Old" })];
    const renameSession = vi.fn<
      (sessionPath: string, currentName: string | undefined) => Promise<void>
    >(async () => {
      throw new Error("read-only session file");
    });

    const keybindings = new KeybindingsManager();
    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { renameSession, showRenameHint: true, keybindings },
    );
    await flushPromises();

    selector.getSessionList().handleInput(CTRL_R);
    selector.handleInput("\r");
    await flushPromises();

    const output = selector.render(120).join("\n");
    expect(output).toContain("resume session");
    expect(output).toContain("failed to rename: read-only session file");

    // Leave the selector so the status auto-hide timeout is disposed
    selector.getSessionList().handleInput("\x1b");
  });
});
