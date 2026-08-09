import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import type { JsonObject } from "@synthryn/sypi-coding-agent/extension-api";
import type { SelectListTheme } from "@synthryn/sypi-tui";
import { createHarness } from "../../../../test/harness.ts";
import { BOARD_HINT, createCaffeinateBoard } from "./src/board.ts";
import { CaffeinateController } from "./src/controller.ts";
import { getInhibitorCommand, splitArgv, type InhibitorDiscovery } from "./src/inhibitors.ts";
import { registerCaffeinate } from "./src/index.ts";
import type { ProcessFactory } from "./src/process.ts";
import { SettingsStore } from "./src/settings.ts";
import type { ProcessHandle } from "./src/types.ts";

const IDENTITY_LIST_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

class FakeProcess extends EventEmitter {
  readonly stdin: ChildProcess["stdin"] = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  kill(signal?: NodeJS.Signals): boolean {
    this.killed = true;
    this.signalCode = signal ?? null;
    return true;
  }
}

function asProcessHandle(child: FakeProcess): ProcessHandle {
  return child as unknown as ProcessHandle;
}

describe("inhibitor discovery", () => {
  it("keeps custom argv quoted and never requests a shell", () => {
    expect(splitArgv("helper --label 'SyPi agent' \"two words\"")).toEqual([
      "helper",
      "--label",
      "SyPi agent",
      "two words",
    ]);
    const command = getInhibitorCommand("display", {
      platform: "linux",
      environment: { SYPI_CAFFEINATE_COMMAND: "helper --label 'SyPi agent'" },
    });
    expect(command).toMatchObject({
      command: "helper",
      args: ["--label", "SyPi agent"],
      custom: true,
    });
  });

  it("selects native macOS and Linux inhibitors by mode", () => {
    const mac = getInhibitorCommand("display", {
      platform: "darwin",
      exists: (name) => name === "caffeinate",
    });
    expect(mac).toMatchObject({ command: "caffeinate", args: ["-dimsu"] });

    const linux = getInhibitorCommand("sleep", {
      platform: "linux",
      exists: (name) => name === "systemd-inhibit",
    });
    expect(linux).toMatchObject({ command: "systemd-inhibit" });
    expect(linux?.args[0]).toBe("--what=sleep");
    expect(linux?.args).toContain("--mode=block");
  });

  it("uses PowerShell execution-state calls on Windows", () => {
    const command = getInhibitorCommand("sleep", {
      platform: "win32",
      exists: (name) => name === "powershell.exe",
    });
    expect(command).toMatchObject({
      command: "powershell.exe",
      releaseOnStdinClose: true,
    });
    expect(command?.args).toContain("-NoProfile");
    expect(command?.args.at(-1)).toContain("SetThreadExecutionState");
  });

  it("prefers PowerShell execution-state calls inside WSL", () => {
    const command = getInhibitorCommand("display", {
      platform: "linux",
      wsl: true,
      exists: (name) => name === "powershell.exe",
    });
    expect(command).toMatchObject({
      command: "powershell.exe",
      releaseOnStdinClose: true,
    });
  });

  it("fails closed when the platform has no supported inhibitor", () => {
    const discovery: InhibitorDiscovery = {
      platform: "freebsd",
      exists: () => false,
    };
    expect(getInhibitorCommand("display", discovery)).toBeUndefined();
  });
});

describe("settings store", () => {
  it("loads defaults, rejects malformed state, and atomically saves mode", () => {
    let raw: JsonObject | undefined;
    const store = new SettingsStore({
      now: () => 100,
      io: {
        read: () => raw,
        update: (mutate) => {
          const next = mutate(raw);
          raw = next;
          return next;
        },
      },
    });
    expect(store.load()).toMatchObject({ mode: "display", updatedAt: 100 });
    const saved = store.save("sleep");
    expect(saved).toMatchObject({ mode: "sleep", updatedAt: 100 });
    expect(store.load()).toEqual(saved);
    raw = { version: 99, mode: "sleep", updatedAt: 100 };
    const notices: string[] = [];
    expect(store.load((message) => notices.push(message)).mode).toBe("display");
    expect(notices[0]).toContain("caffeinate: invalid settings file");
  });
});

describe("caffeinate board", () => {
  it("renders its legend and keeps q as a safe cancel", () => {
    const actions: unknown[] = [];
    const board = createCaffeinateBoard(
      "display",
      false,
      IDENTITY_LIST_THEME,
      (action) => actions.push(action),
      true,
    );
    expect(board.render(20).join("\n")).toContain("display awake");
    expect(BOARD_HINT).toContain("q/esc close");
    board.handleInput?.("s");
    board.handleInput?.("q");
    expect(actions).toEqual([{ kind: "status" }, undefined]);
  });
});

describe("caffeinate lifecycle", () => {
  it("starts on agent_start and releases on agent_end", async () => {
    const h = createHarness();
    const children: FakeProcess[] = [];
    const processes: ProcessFactory = {
      spawn: () => {
        const child = new FakeProcess();
        children.push(child);
        return asProcessHandle(child);
      },
    };
    registerCaffeinate(h.pi, {
      discovery: { platform: "darwin", exists: (name) => name === "caffeinate" },
      processes,
    });
    await h.emit("session_start", { type: "session_start" });
    expect(children).toHaveLength(0);
    await h.emit("agent_start", { type: "agent_start" });
    expect(children).toHaveLength(1);
    expect(h.statuses.get("caffeinate")).toBe("caffeinate: display awake");
    await h.emit("agent_end", { type: "agent_end" });
    expect(children[0]?.killed).toBe(true);
    expect(h.statuses.has("caffeinate")).toBe(false);
  });

  it("applies a direct mode command and stops safely", async () => {
    const h = createHarness();
    const children: FakeProcess[] = [];
    registerCaffeinate(h.pi, {
      discovery: { platform: "darwin", exists: () => true },
      processes: {
        spawn: () => {
          const child = new FakeProcess();
          children.push(child);
          return asProcessHandle(child);
        },
      },
    });
    await h.emit("agent_start", { type: "agent_start" });
    await h.runCommand("caffeinate", "sleep");
    expect(h.notifications.at(-1)?.message).toContain("mode set to system awake");
    expect(children).toHaveLength(2);
    expect(children[0]?.killed).toBe(true);
    await h.runCommand("caffeinate", "stop");
    expect(children[1]?.killed).toBe(true);
    expect(h.statuses.has("caffeinate")).toBe(false);
  });

  it("reports unavailable optional capability without throwing", () => {
    const h = createHarness();
    const controller = new CaffeinateController({
      discovery: { platform: "freebsd", exists: () => false },
    });
    controller.agentStart(h.ctx);
    expect(h.notifications.at(-1)?.message).toContain("caffeinate: no supported sleep inhibitor");
    expect(h.statuses.get("caffeinate")).toBe("caffeinate: unavailable");
  });
});
