/**
 * Plan (read-only) mode: the Shift+Tab toggle, the tool-authority gate (read
 * allowed / mutating denied with a clear message), and the mode's
 * session-local state. Plan mode is module state, so every test resets it.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { isMutatingTool, isPlanMode, setPlanMode } from "../src/core/plan-mode.ts";
import {
  type AuthorityRequest,
  authorizeToolCall,
  resetToolAuthority,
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

describe("plan mode", () => {
  let tempDir: string;
  let priorAgentDir: string | undefined;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sypi-plan-mode-test-"));
    priorAgentDir = process.env[ENV_AGENT_DIR];
    process.env[ENV_AGENT_DIR] = tempDir;
    setPlanMode(false);
  });

  afterEach(() => {
    setPlanMode(false);
    resetToolAuthority();
    if (priorAgentDir === undefined) Reflect.deleteProperty(process.env, ENV_AGENT_DIR);
    else process.env[ENV_AGENT_DIR] = priorAgentDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("toggles session-local state on and off", () => {
    expect(isPlanMode()).toBe(false);
    expect(setPlanMode(true)).toBe(true);
    expect(isPlanMode()).toBe(true);
    expect(setPlanMode(true)).toBe(false);
    expect(setPlanMode(false)).toBe(true);
    expect(isPlanMode()).toBe(false);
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

  it("denies mutating tools with a clear message and allows reads while active", async () => {
    setPlanMode(true);
    expect(await authorizeToolCall(request("read", { path: "/tmp/a.txt" }))).toEqual({
      authorized: true,
    });
    const edit = await authorizeToolCall(request("edit", { filePath: "/tmp/a.txt" }));
    expect(edit.authorized).toBe(false);
    expect(edit.reason).toContain("plan mode");
    expect(edit.reason).toContain("`edit` denied");
    expect(edit.reason).toContain("Shift+Tab");
    const bash = await authorizeToolCall(request("bash", { command: "ls" }));
    expect(bash.authorized).toBe(false);
  });

  it("re-authorizes the same call once plan mode ends", async () => {
    setPlanMode(true);
    expect((await authorizeToolCall(request("write", { path: "/tmp/a.txt" }))).authorized).toBe(
      false,
    );
    setPlanMode(false);
    expect((await authorizeToolCall(request("write", { path: "/tmp/a.txt" }))).authorized).toBe(
      true,
    );
  });

  it("binds shift+tab to plan mode and frees it from thinking-level cycling", () => {
    const keybindings = new KeybindingsManager();
    expect(keybindings.getKeys("app.planMode")).toEqual(["shift+tab"]);
    expect(keybindings.matches("\x1b[Z", "app.planMode")).toBe(true);
    expect(keybindings.getKeys("app.thinking.cycle")).toEqual([]);
    expect(keybindings.matches("\x1b[Z", "app.thinking.cycle")).toBe(false);
  });

  it("dispatches the composer toggle into mode state, editor, and status", () => {
    const editorCalls: boolean[] = [];
    const statuses: string[] = [];
    const context = {
      defaultEditor: { setPlanMode: (planMode: boolean) => editorCalls.push(planMode) },
      showStatus: (message: string) => statuses.push(message),
      ui: { requestRender: vi.fn<() => void>() },
    };
    const togglePlanMode = (
      InteractiveMode.prototype as unknown as {
        togglePlanMode(this: typeof context): void;
      }
    ).togglePlanMode.bind(context);

    togglePlanMode.call(context);
    expect(isPlanMode()).toBe(true);
    expect(editorCalls).toEqual([true]);
    expect(statuses).toEqual(["plan mode: on - edits and side-effectful commands are blocked"]);
    expect(context.ui.requestRender).toHaveBeenCalledOnce();

    togglePlanMode.call(context);
    expect(isPlanMode()).toBe(false);
    expect(editorCalls).toEqual([true, false]);
    expect(statuses).toEqual([
      "plan mode: on - edits and side-effectful commands are blocked",
      "plan mode: off",
    ]);
  });
});
