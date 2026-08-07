import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  allSelfUpdateCommands,
  detectInstallChannel,
  runSelfUpdate,
  selfUpdateCommand,
} from "../src/core/self-update.ts";

const npmPrefixStub = async (
  command: string,
  args: readonly string[],
): Promise<{ code: number; stdout: string }> => {
  if (command === "npm" && args[0] === "prefix") {
    return { code: 0, stdout: "/usr/local" };
  }
  return { code: 1, stdout: "" };
};

const brewPrefixStub = async (command: string): Promise<{ code: number; stdout: string }> => {
  if (command === "brew") {
    return { code: 0, stdout: "/opt/homebrew/opt/sypi" };
  }
  return { code: 1, stdout: "" };
};

const failedProbeStub = async (): Promise<{ code: number; stdout: string }> => ({
  code: 1,
  stdout: "",
});

describe("detectInstallChannel", () => {
  it("detects npm global installs by npm prefix -g", async () => {
    const channel = await detectInstallChannel({
      run: npmPrefixStub,
      entryPath: "/usr/local/lib/node_modules/@synthryn/sypi-coding-agent/dist/cli.js",
    });
    expect(channel).toBe("npm");
  });

  it("detects homebrew installs when the npm probe fails", async () => {
    const channel = await detectInstallChannel({
      run: brewPrefixStub,
      entryPath: "/opt/homebrew/bin/sypi",
    });
    expect(channel).toBe("brew");
  });

  it("detects install-script installs by entry path under ~/.local/bin", async () => {
    const channel = await detectInstallChannel({
      run: failedProbeStub,
      home: "/Users/tester",
      entryPath: join("/Users/tester", ".local", "bin", "sypi"),
    });
    expect(channel).toBe("install-script");
  });

  it("returns unknown when no probe matches", async () => {
    const channel = await detectInstallChannel({
      run: failedProbeStub,
      entryPath: "/opt/custom/sypi",
    });
    expect(channel).toBe("unknown");
  });
});

describe("selfUpdateCommand", () => {
  it("returns the npm update command", () => {
    expect(selfUpdateCommand("npm")).toBe("npm install -g @synthryn/sypi-coding-agent@latest");
  });

  it("returns the brew update command", () => {
    expect(selfUpdateCommand("brew")).toBe("brew upgrade Synthryn/homebrew-sypi/sypi");
  });

  it("returns the install-script update command", () => {
    expect(selfUpdateCommand("install-script")).toBe(
      "curl -fsSL https://synthryn.com/sypi/install | sh",
    );
  });
});

describe("allSelfUpdateCommands", () => {
  it("lists npm, brew, install-script in order", () => {
    const commands = allSelfUpdateCommands();
    expect(commands).toHaveLength(3);
    expect(commands[0]).toBe("npm install -g @synthryn/sypi-coding-agent@latest");
    expect(commands[1]).toBe("brew upgrade Synthryn/homebrew-sypi/sypi");
    expect(commands[2]).toBe("curl -fsSL https://synthryn.com/sypi/install | sh");
  });
});

describe("runSelfUpdate", () => {
  it("spawns npm install -g for the npm channel", async () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    const spawn = async (command: string, args: readonly string[]): Promise<number> => {
      calls.push({ command, args: [...args] });
      return 0;
    };
    const result = await runSelfUpdate("npm", { spawn });
    expect(calls).toEqual([
      { command: "npm", args: ["install", "-g", "@synthryn/sypi-coding-agent@latest"] },
    ]);
    expect(result).toEqual({ ok: true, code: 0 });
  });

  it("spawns sh -c for the install-script channel", async () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    const spawn = async (command: string, args: readonly string[]): Promise<number> => {
      calls.push({ command, args: [...args] });
      return 0;
    };
    const result = await runSelfUpdate("install-script", { spawn });
    expect(calls).toEqual([
      {
        command: "sh",
        args: ["-c", "curl -fsSL https://synthryn.com/sypi/install | sh"],
      },
    ]);
    expect(result.ok).toBe(true);
  });

  it("reports failure when the child exits non-zero", async () => {
    const result = await runSelfUpdate("npm", { spawn: async () => 1 });
    expect(result).toEqual({ ok: false, code: 1 });
  });
});
