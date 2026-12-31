import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UsageError } from "../../../../apps/sypi/src/cli/usage.ts";
import { parseArguments, runtimeArguments } from "../../../../apps/sypi/src/runtime/launch-args.ts";

describe("launch arguments", () => {
  it("reject what the client would, so no early runtime is started for them", () => {
    for (const bad of [
      ["--ui", "bogus"],
      ["--idle-timeout-ms", "2147483647"],
      ["--skill", "x"],
      ["--theme"],
      ["--theme", "--workspace"],
      ["--theme", "a", "--theme", "b"],
    ]) {
      expect(() => parseArguments(bad), bad.join(" ")).toThrowError(UsageError);
    }
  });

  it("turn each --plugin-dir into one folder list for this run", () => {
    const { overrides } = parseArguments(["--plugin-dir", "/a", "--plugin-dir", "/b"]);
    expect(overrides).toEqual([{ id: "pluginBundles.directories", raw: '["/a","/b"]' }]);
  });

  it("install no plugin in someone else's runtime for a run", () => {
    const folder = mkdtempSync(join(tmpdir(), "sypi-sdk-plugin-"));
    writeFileSync(join(folder, "sypi-plugin.json"), "{}");
    try {
      expect(() => parseArguments(["--connect", "/s", "--plugin-dir", folder])).toThrowError(
        "--plugin-dir cannot be combined with --connect",
      );
      expect(parseArguments(["--plugin-dir", folder]).pluginFolders).toEqual([folder]);
      // A folder with a plugin bundle in it is refused the same way.
      rmSync(join(folder, "sypi-plugin.json"));
      expect(() => parseArguments(["--connect", "/s", "--plugin-dir", folder])).toThrowError(
        "--plugin-dir cannot be combined with --connect",
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("have no attach mode that would skip the early launch", () => {
    expect(() =>
      parseArguments(["--socket-path", "/tmp/s", "--user-credential", "/tmp/t"]),
    ).toThrowError(UsageError);
  });

  it("give the early launch and the attach one exact runtime command line", () => {
    expect(runtimeArguments("/s", "/w", 250)).toEqual([
      "--state-directory",
      "/s",
      "--workspace",
      "/w",
      "--tool-heartbeat-ms",
      "250",
    ]);
    expect(runtimeArguments("/s", "/w", 500)).not.toEqual(runtimeArguments("/s", "/w", 250));
  });

  it("pass --fixture-provider through to the runtime, once and without a value", () => {
    const args = parseArguments(["--fixture-provider", "--theme", "night"]);
    expect(args.fixtureProvider).toBe(true);
    expect(args.overrides).toEqual([{ id: "theme.id", raw: "night" }]);
    expect(runtimeArguments("/s", "/w", 250, args.fixtureProvider)).toContain("--fixture-provider");
    expect(runtimeArguments("/s", "/w", 250, false)).not.toContain("--fixture-provider");
    expect(() => parseArguments(["--fixture-provider", "--fixture-provider"])).toThrowError(
      UsageError,
    );
  });

  it("pass the fixture scenario to the runtime only together with the fixture provider", () => {
    const args = parseArguments(["--fixture-provider", "--fixture-scenario", "subagents"]);
    expect(args.fixtureScenario).toBe("subagents");
    expect(runtimeArguments("/s", "/w", 250, true, undefined, args.fixtureScenario)).toEqual(
      expect.arrayContaining(["--fixture-provider-scenario", "subagents"]),
    );
    expect(runtimeArguments("/s", "/w", 250, true)).not.toContain("--fixture-provider-scenario");
    expect(() => parseArguments(["--fixture-scenario", "subagents"])).toThrowError(UsageError);
    expect(() =>
      parseArguments(["--fixture-provider", "--fixture-scenario", "unknown"]),
    ).toThrowError(UsageError);
  });

  it("hand the runtime the file and command ceilings the settings name, leaving out what is not installed", () => {
    const access = {
      files: ".",
      fileWrites: "src",
      commands: ["/bin/sh", "/no/such/program"],
      commandApproval: "always-ask",
    };
    const args = runtimeArguments("/s", "/w", 250, false, access);
    expect(args.slice(6)).toEqual([
      "--allow-files",
      ".",
      "--allow-file-writes",
      "src",
      "--allow-command",
      "/bin/sh",
      "--command-approval",
      "always-ask",
    ]);
    const none = runtimeArguments("/s", "/w", 250, false, {
      ...access,
      files: "",
      fileWrites: "",
      commands: [],
    });
    expect(none).toEqual(runtimeArguments("/s", "/w", 250));
  });
});

describe("launch arguments for the runtime's limits and command reviewer", () => {
  const access = {
    files: "",
    fileWrites: "",
    commands: [process.execPath],
    commandApproval: "ask",
    tuning: { commandTimeoutSeconds: 5 },
    reviewer: { provider: "openai-responses", model: "m", credential: "c", maximumRisk: "low" },
  };

  it("carry the tuning as one JSON argument and the reviewer only with programs to review", () => {
    const args = runtimeArguments("/s", "/w", 250, false, access);
    expect(args[args.indexOf("--tuning") + 1]).toBe('{"commandTimeoutSeconds":5}');
    expect(args.slice(args.indexOf("--command-reviewer-provider"))).toEqual([
      "--command-reviewer-provider",
      "openai-responses",
      "--command-reviewer-model",
      "m",
      "--command-reviewer-credential",
      "c",
      "--command-reviewer-maximum-risk",
      "low",
      "--tuning",
      '{"commandTimeoutSeconds":5}',
    ]);
    const none = runtimeArguments("/s", "/w", 250, false, { ...access, commands: [] });
    expect(none).not.toContain("--command-reviewer-provider");
    expect(runtimeArguments("/s", "/w", 250)).not.toContain("--tuning");
  });
});
