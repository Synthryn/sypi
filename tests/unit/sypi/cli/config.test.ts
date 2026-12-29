import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../../../../apps/sypi/src/cli/config.ts";
import { confirmSettingsReadable } from "../../../../apps/sypi/src/cli/shared-io.ts";
import { harness } from "./support.ts";

const settingsFile = (io: ReturnType<typeof harness>): string =>
  join(io.home, "config", "settings.toml");

const answer = (text: string) => () => Promise.resolve(text);

describe("sypi --config", () => {
  it("sets a value, then reads it back with where it came from", async () => {
    const io = harness();
    expect(await run(["set", "toasts.max", "7"], io)).toBe(0);
    expect(readFileSync(settingsFile(io), "utf8")).toMatch(/max\s*=\s*7/u);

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
    expect(existsSync(settingsFile(io))).toBe(false);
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

  it("shows which sandbox mode and offline switch are in force", async () => {
    const io = harness({ interactive: true, answers: ["y", "y"] });
    await run(["set", "runtime.sandbox", "workspace"], io);
    await run(["set", "privacy.offline", "true"], io);
    io.stdout.length = 0;
    await run(["get", "runtime.sandbox"], io);
    await run(["get", "privacy.offline"], io);
    expect(io.text()).toContain('runtime.sandbox = "workspace"');
    expect(io.text()).toContain("privacy.offline = true");
  });

  it("keeps the rest of a file with an unknown key and names the key on stderr", async () => {
    const io = harness();
    mkdirSync(join(io.home, "config"));
    writeFileSync(settingsFile(io), "[toasts]\nmax = 7\nbogus = 1\n");
    expect(await run(["list", "toasts.max"], io)).toBe(0);
    expect(io.text()).toContain("toasts.max = 7  [global]");
    expect(io.stderr.join("")).toMatch(/settings\.toml:3 \[toasts\.bogus\]/u);
  });

  it("refuses a theme that does not exist", async () => {
    const io = harness();
    expect(await run(["set", "theme.id", "nosuch"], io)).toBe(2);
    expect(io.stderr.join("")).toContain('unknown theme "nosuch"');
    expect(existsSync(settingsFile(io))).toBe(false);
  });

  it("does not go on past a file that cannot be parsed without a yes", async () => {
    const problems = [
      { file: "s.toml", key: "", line: 1, message: "bad", unreadable: true },
    ] as const;
    await expect(
      confirmSettingsReadable({ problems }, { interactive: false, ask: answer("y") }),
    ).rejects.toThrow("s.toml:1: bad");
    await expect(
      confirmSettingsReadable({ problems }, { interactive: true, ask: answer("") }),
    ).rejects.toThrow("nothing was sent");
    await confirmSettingsReadable({ problems }, { interactive: true, ask: answer("y") });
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
      expect(io.stderr.join("")).toContain("deleting or overwriting files");
      expect(readFileSync(settingsFile(io), "utf8")).toContain("approve-all");
    });

    it("is not written when the person declines", async () => {
      const io = harness({ interactive: true, answers: ["n"] });
      expect(await run(["set", "runtime.commandApproval", "approve-all"], io)).toBe(2);
      expect(existsSync(settingsFile(io))).toBe(false);
    });
  });
});
