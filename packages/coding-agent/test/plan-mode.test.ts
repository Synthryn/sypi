/** Shift+Tab session modes and the plan-mode authority gate. */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { isMutatingTool, nextSessionMode } from "../src/core/session-mode.ts";
import {
  type AuthorityRequest,
  authorizeToolCall,
  currentSessionMode,
  cycleSessionMode,
  resetAuthoritySession,
  resetToolAuthority,
  setSessionMode,
  type SessionMode,
} from "../src/core/tool-authority.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

function request(tool: string, args: Record<string, unknown>): AuthorityRequest {
  return {
    tool,
    toolCallId: "call-plan",
    args,
    cwd: "/tmp",
    notify: () => {},
  };
}

describe("session mode", () => {
  let tempDir: string;
  let priorAgentDir: string | undefined;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sypi-session-mode-test-"));
    priorAgentDir = process.env[ENV_AGENT_DIR];
    process.env[ENV_AGENT_DIR] = tempDir;
    resetToolAuthority();
  });

  afterEach(() => {
    resetToolAuthority();
    if (priorAgentDir === undefined) Reflect.deleteProperty(process.env, ENV_AGENT_DIR);
    else process.env[ENV_AGENT_DIR] = priorAgentDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("cycles normal to plan to auto to normal", () => {
    expect(nextSessionMode("normal")).toBe("plan");
    expect(nextSessionMode("plan")).toBe("auto");
    expect(nextSessionMode("auto")).toBe("normal");
    expect(currentSessionMode()).toBe("normal");
    expect(cycleSessionMode()).toBe("plan");
    expect(cycleSessionMode()).toBe("auto");
    expect(cycleSessionMode()).toBe("normal");
  });

  it("resets the mode at a session boundary", () => {
    expect(setSessionMode("auto")).toBe(true);
    expect(currentSessionMode()).toBe("auto");
    resetAuthoritySession();
    expect(currentSessionMode()).toBe("normal");
  });

  it("classifies mutating tools by name and leaves read-only tools open", () => {
    for (const tool of ["edit", "write", "bash", "apply-patch", "hashline"]) {
      expect(isMutatingTool(tool)).toBe(true);
    }
    for (const tool of ["read", "grep", "find", "ls"]) {
      expect(isMutatingTool(tool)).toBe(false);
    }
    expect(isMutatingTool("unknown-tool")).toBe(false);
  });

  it("denies mutations in plan and re-authorizes them after the mode advances", async () => {
    setSessionMode("plan");
    expect(await authorizeToolCall(request("read", { path: "/tmp/a.txt" }))).toEqual({
      authorized: true,
    });
    const edit = await authorizeToolCall(request("edit", { filePath: "/tmp/a.txt" }));
    expect(edit.authorized).toBe(false);
    expect(edit.reason).toContain("plan mode");
    expect(edit.reason).toContain("`edit` denied");
    expect(edit.reason).toContain("Shift+Tab");
    expect((await authorizeToolCall(request("bash", { command: "ls" }))).authorized).toBe(false);

    cycleSessionMode();
    expect(currentSessionMode()).toBe("auto");
    expect((await authorizeToolCall(request("edit", { filePath: "/tmp/a.txt" }))).authorized).toBe(
      true,
    );
  });

  it("binds shift+tab to the session-mode cycle and not thinking-level cycling", () => {
    const keybindings = new KeybindingsManager();
    expect(keybindings.getKeys("app.planMode")).toEqual(["shift+tab"]);
    expect(keybindings.matches("\x1b[Z", "app.planMode")).toBe(true);
    expect(keybindings.getKeys("app.thinking.cycle")).toEqual([]);
    expect(keybindings.matches("\x1b[Z", "app.thinking.cycle")).toBe(false);
  });

  it("dispatches all three modes into authority state, editor, and lowercase status", () => {
    const modes: SessionMode[] = ["plan", "auto", "normal"];
    const editorCalls: SessionMode[] = [];
    const statuses: string[] = [];
    const context = {
      session: { cycleSessionMode: () => modes.shift() ?? "normal" },
      defaultEditor: { setSessionMode: (mode: SessionMode) => editorCalls.push(mode) },
      showStatus: (message: string) => statuses.push(message),
      ui: { requestRender: vi.fn<() => void>() },
    };
    const cycle = (
      InteractiveMode.prototype as unknown as {
        cycleSessionMode(this: typeof context): void;
      }
    ).cycleSessionMode.bind(context);

    cycle.call(context);
    cycle.call(context);
    cycle.call(context);

    expect(editorCalls).toEqual(["plan", "auto", "normal"]);
    expect(statuses).toEqual([
      "sypi mode: plan - edits and side-effectful commands are blocked",
      "sypi mode: auto - ordinary approvals run without asking",
      "sypi mode: normal - approvals ask when needed",
    ]);
    expect(context.ui.requestRender).toHaveBeenCalledTimes(3);
  });
});
