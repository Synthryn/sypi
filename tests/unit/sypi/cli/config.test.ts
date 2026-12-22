import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../../../../apps/sypi/src/cli/config.ts";
import { harness } from "./support.ts";

const settingsFile = (io: ReturnType<typeof harness>): string =>
  join(io.home, "config", "settings.toml");

describe("sypi --config", () => {
  it("sets a value, then reads it back with where it came from", async () => {
    const io = harness();
    expect(await run(["set", "toasts.max", "7"], io)).toBe(0);
    const file = join(io.home, "config", "settings.toml");
    expect(readFileSync(file, "utf8")).toMatch(/max\s*=\s*7/u);

    io.stdout.length = 0;
    expect(await run(["get", "toasts.max"], io)).toBe(0);
    expect(io.text()).toContain("toasts.max = 7");
    expect(io.text()).toMatch(/source: global .*settings\.toml:\d+/u);

    io.stdout.length = 0;
    await run(["get", "toasts.slide"], io); // never set: the default
    expect(io.text()).toContain("source: default");
  });

  it("refuses a value the setting does not accept and writes nothing", async () => {
    const io = harness();
    expect(await run(["set", "startup.changelog", "nightly"], io)).toBe(2);
    expect(io.stderr.join("")).toContain("once");
    expect(existsSync(join(io.home, "config", "settings.toml"))).toBe(false);
    expect(await run(["set", "toasts.max", "many"], io)).toBe(2);
    // A valid control goes through.
    expect(await run(["set", "startup.changelog", "off"], io)).toBe(0);
  });

  it("writes the project layer, but not for a setting a project may not set", async () => {
    const io = harness({ interactive: true, answers: ["y", "y"] });
    expect(await run(["set", "toasts.max", "3", "--scope", "project"], io)).toBe(0);
    expect(existsSync(join(io.workspace, ".sypi", "settings.toml"))).toBe(true);
    expect(
      await run(["set", "models.signInUrls", "x=https://a.test", "--scope", "project"], io),
    ).toBe(2);
    expect(io.stderr.join("")).toContain("cannot be set in the project layer");
    expect(await run(["set", "models.signInUrls", "x=https://a.test"], io)).toBe(0);
  });

  it("suggests the closest settings for a mistyped key", async () => {
    const io = harness();
    expect(await run(["get", "toast.max"], io)).toBe(2);
    expect(io.stderr.join("")).toContain("closest: toasts.max");
  });

  it("masks a changed sensitive value and lists only what was changed", async () => {
    const io = harness({ interactive: true, answers: ["y"] });
    await run(["set", "models.signInUrls", "x=https://user:hunter2pass@a.test"], io);
    await run(["set", "toasts.max", "7"], io);
    io.stdout.length = 0;
    await run(["get", "models.signInUrls"], io);
    await run(["list", "--changed"], io);
    expect(io.text()).not.toContain("hunter2pass");
    expect(io.text()).toContain("toasts.max = 7  [global]");
    expect(io.text()).not.toContain("toasts.slide");
    io.stdout.length = 0;
    await run(["list", "toasts.s"], io);
    expect(io.text()).toContain("toasts.slide = true  [default]");
  });

  describe("a sensitive setting", () => {
    it("is refused without a terminal, and nothing is written", async () => {
      const io = harness({ answers: ["y"] });
      expect(await run(["set", "runtime.commandApproval", "approve-all"], io)).toBe(2);
      expect(io.stderr.join("")).toContain("sensitive");
      expect(io.asked).toEqual([]);
      expect(existsSync(settingsFile(io))).toBe(false);
      // Control: a setting that is not sensitive is written without one.
      expect(await run(["set", "toasts.max", "7"], io)).toBe(0);
    });

    it("is written once the person confirms a prompt naming the key and value", async () => {
      const io = harness({ interactive: true, answers: ["y"] });
      expect(await run(["set", "runtime.commandApproval", "approve-all"], io)).toBe(0);
      expect(io.asked.join("")).toContain("runtime.commandApproval");
      expect(io.asked.join("")).toContain("approve-all");
      expect(io.stderr.join("")).toContain("delete or overwrite files");
      expect(readFileSync(settingsFile(io), "utf8")).toContain("approve-all");
    });

    it("is not written when the person declines", async () => {
      const io = harness({ interactive: true, answers: ["n"] });
      expect(await run(["set", "runtime.commandApproval", "approve-all"], io)).toBe(2);
      expect(existsSync(settingsFile(io))).toBe(false);
    });
  });
});
