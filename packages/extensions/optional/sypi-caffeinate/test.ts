import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "@synthryn/sypi-coding-agent/extension-api";
import type { RenderContext, RenderedRegion, SelectListTheme } from "@synthryn/sypi-tui";
import { cleanupActiveHarnesses, createHarness } from "../../../../test/harness.ts";
import { BOARD_HINT, createCaffeinateBoard } from "./src/board.ts";
import { CaffeinateController } from "./src/controller.ts";
import { getInhibitorCommand, splitArgv, type InhibitorDiscovery } from "./src/inhibitors.ts";
import { registerCaffeinate } from "./src/index.ts";
import {
  inhibitorEnvironment,
  liveProcessFactory,
  startInhibitor,
  stopInhibitor,
  type ProcessFactory,
} from "./src/process.ts";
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

function pointerContext(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: region.row + rowOffset,
        column: region.column + columnOffset,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      pointerContext(regions, rowOffset + rows, columnOffset + columns),
  };
}

const realChildren: ChildProcess[] = [];
const temporaryRoots: string[] = [];

afterEach(cleanupActiveHarnesses);

afterEach(() => {
  for (const child of realChildren.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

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

  it("preserves ordinary Windows path separators", () => {
    expect(
      splitArgv(String.raw`"C:\Program Files\Awake\awake.exe" --state C:\Temp\awake.json`),
    ).toEqual([
      String.raw`C:\Program Files\Awake\awake.exe`,
      "--state",
      String.raw`C:\Temp\awake.json`,
    ]);
    expect(splitArgv(String.raw`helper C:\Tools\awake.exe`)).toEqual([
      "helper",
      String.raw`C:\Tools\awake.exe`,
    ]);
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

describe("inhibitor process boundary", () => {
  it("spawns with an exact minimal environment, safe cwd, and hidden Windows window", () => {
    const child = new FakeProcess();
    let options: SpawnOptions | undefined;
    startInhibitor(
      { command: "inhibitor", args: ["--hold"], description: "test" },
      {
        spawn: (_command, _args, received) => {
          options = received;
          return asProcessHandle(child);
        },
      },
      () => {},
      () => {},
      {
        platform: "linux",
        environment: {
          PATH: "/usr/bin:/bin",
          HOME: "/tmp/user",
          XDG_RUNTIME_DIR: "/run/user/1000",
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
          ANTHROPIC_API_KEY: "provider-secret",
          OPENAI_API_KEY: "provider-secret",
          SYPI_MODEL: "private-model",
          NODE_OPTIONS: "--inspect",
        },
      },
    );
    expect(options).toEqual({
      cwd: tmpdir(),
      detached: false,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: "/tmp/user",
        XDG_RUNTIME_DIR: "/run/user/1000",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      },
      shell: false,
      stdio: ["ignore", "ignore", "ignore"],
      windowsHide: true,
    });
  });

  it("keeps only Windows process essentials with case-insensitive source keys", () => {
    expect(
      inhibitorEnvironment("win32", {
        Path: String.raw`C:\Windows\System32`,
        PathExt: ".EXE;.CMD",
        SystemRoot: String.raw`C:\Windows`,
        TEMP: String.raw`C:\Temp`,
        AZURE_OPENAI_API_KEY: "provider-secret",
      }),
    ).toEqual({
      PATH: String.raw`C:\Windows\System32`,
      PATHEXT: ".EXE;.CMD",
      SYSTEMROOT: String.raw`C:\Windows`,
      TEMP: String.raw`C:\Temp`,
    });
  });

  it("drives a real Node CLI process through startup, stdin release, and cleanup", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-caffeinate-process-"));
    temporaryRoots.push(root);
    const marker = join(root, "release.txt");
    const script = [
      'const fs = require("node:fs")',
      "const marker = process.argv[1]",
      'fs.writeFileSync(marker, "started\\n")',
      "process.stdin.resume()",
      'process.stdin.once("end", () => fs.appendFileSync(marker, "released\\n"))',
    ].join(";");
    const factory: ProcessFactory = {
      spawn: (command, args, options) => {
        const child = liveProcessFactory.spawn(command, args, options) as ChildProcess;
        realChildren.push(child);
        return child;
      },
    };
    const command = {
      command: process.execPath,
      args: ["-e", script, marker],
      description: "Node stdin inhibitor",
      releaseOnStdinClose: true,
    };
    const child = startInhibitor(
      command,
      factory,
      () => {},
      () => {},
    );
    await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 3_000 });
    stopInhibitor(child, command);
    await vi.waitFor(() => expect(readFileSync(marker, "utf8")).toContain("released"), {
      timeout: 3_000,
    });
    await vi.waitFor(() => expect((child as ChildProcess).exitCode).toBe(0), { timeout: 3_000 });
  });

  it.skipIf(process.platform === "win32")(
    "delivers SIGTERM to a real inhibitor and lets it clean up",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "sypi-caffeinate-signal-"));
      temporaryRoots.push(root);
      const marker = join(root, "signal.txt");
      const script = [
        'const fs = require("node:fs")',
        "const marker = process.argv[1]",
        'process.once("SIGTERM", () => { fs.appendFileSync(marker, "signal\\n"); process.exit(0) })',
        'fs.writeFileSync(marker, "started\\n")',
        "setInterval(() => {}, 1000)",
      ].join(";");
      const factory: ProcessFactory = {
        spawn: (command, args, options) => {
          const child = liveProcessFactory.spawn(command, args, options) as ChildProcess;
          realChildren.push(child);
          return child;
        },
      };
      const command = {
        command: process.execPath,
        args: ["-e", script, marker],
        description: "Node signal inhibitor",
      };
      const child = startInhibitor(
        command,
        factory,
        () => {},
        () => {},
      );
      await vi.waitFor(() => expect(readFileSync(marker, "utf8")).toContain("started"), {
        timeout: 3_000,
      });
      stopInhibitor(child, command);
      await vi.waitFor(() => expect(readFileSync(marker, "utf8")).toContain("signal"), {
        timeout: 3_000,
      });
      await vi.waitFor(() => expect((child as ChildProcess).exitCode).toBe(0), { timeout: 3_000 });
    },
  );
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

  it("forwards typed input, cancellation, and shared pointer regions", () => {
    const actions: unknown[] = [];
    const regions: RenderedRegion[] = [];
    const board = createCaffeinateBoard(
      "display",
      true,
      IDENTITY_LIST_THEME,
      (action) => actions.push(action),
      true,
    );
    board.render(80, pointerContext(regions));
    expect(board.inputLayer?.pointerPolicy).toBe("full");
    expect(board.cancelClaim?.isActive()).toBe(true);
    expect(regions).toHaveLength(4);

    board.inputLayer?.handleInput({ type: "key", data: "s" });
    regions
      .find((region) => region.id === "select-item-1")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 1,
      });
    board.cancelClaim?.settle({ kind: "keyboard", data: "\x1b" });
    expect(actions).toEqual([{ kind: "status" }, { kind: "mode", mode: "sleep" }, undefined]);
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
