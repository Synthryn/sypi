import { describe, expect, it, vi } from "vitest";
import {
  checkTmuxKeyboardSetup,
  parseTmuxVersion,
  type TmuxCommandRunner,
} from "../src/core/tmux.ts";

function tmuxRunner(values: {
  readonly extendedKeys?: string;
  readonly extendedKeysFormat?: string;
  readonly version?: string;
}): TmuxCommandRunner {
  return async (args) => {
    if (args[0] === "-V") return values.version;
    if (args.at(-1) === "extended-keys") return values.extendedKeys;
    if (args.at(-1) === "extended-keys-format") return values.extendedKeysFormat;
    return undefined;
  };
}

describe("tmux core integration", () => {
  it("parses release, suffix, and development versions", () => {
    expect(parseTmuxVersion("tmux 3.5")).toEqual({ major: 3, minor: 5 });
    expect(parseTmuxVersion("tmux 3.5a")).toEqual({ major: 3, minor: 5 });
    expect(parseTmuxVersion("tmux next-3.6")).toEqual({ major: 3, minor: 6 });
    expect(parseTmuxVersion("unknown")).toBeUndefined();
  });

  it("does not invoke tmux outside tmux", async () => {
    const runTmux = vi.fn<TmuxCommandRunner>();
    expect(await checkTmuxKeyboardSetup({ tmuxEnvironment: "", runTmux })).toBeUndefined();
    expect(runTmux).not.toHaveBeenCalled();
  });

  it("warns when extended keys are disabled", async () => {
    const warning = await checkTmuxKeyboardSetup({
      tmuxEnvironment: "active",
      runTmux: tmuxRunner({
        extendedKeys: "off",
        extendedKeysFormat: "xterm",
        version: "tmux 3.4",
      }),
    });
    expect(warning).toContain("tmux extended-keys is off");
  });

  it("accepts the supported xterm fallback before tmux 3.5", async () => {
    const warning = await checkTmuxKeyboardSetup({
      tmuxEnvironment: "active",
      runTmux: tmuxRunner({
        extendedKeys: "on",
        extendedKeysFormat: "xterm",
        version: "tmux 3.4",
      }),
    });
    expect(warning).toBeUndefined();
  });

  it("recommends csi-u only when the installed tmux supports it", async () => {
    const warning = await checkTmuxKeyboardSetup({
      tmuxEnvironment: "active",
      runTmux: tmuxRunner({
        extendedKeys: "on",
        extendedKeysFormat: "xterm",
        version: "tmux 3.5a",
      }),
    });
    expect(warning).toContain("csi-u on tmux 3.5 or later");
  });

  it("does not warn for csi-u or an unreachable tmux", async () => {
    expect(
      await checkTmuxKeyboardSetup({
        tmuxEnvironment: "active",
        runTmux: tmuxRunner({
          extendedKeys: "on",
          extendedKeysFormat: "csi-u",
          version: "tmux 3.5",
        }),
      }),
    ).toBeUndefined();
    expect(
      await checkTmuxKeyboardSetup({
        tmuxEnvironment: "active",
        runTmux: tmuxRunner({}),
      }),
    ).toBeUndefined();
  });
});
