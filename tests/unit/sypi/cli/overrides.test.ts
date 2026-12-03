import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { overrideWarnings, resolveOverrides } from "../../../../apps/sypi/src/cli/overrides.ts";
import { UsageError } from "../../../../apps/sypi/src/cli/usage.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { commandApproval } from "../../../../apps/sypi/src/config/domains/runtime.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const warn = (raw: string) =>
  overrideWarnings(resolveOverrides(SETTINGS, [{ id: "runtime.commandApproval", raw }]));

describe("per-run setting overrides", () => {
  it("apply from the first read, even to a setting that otherwise waits for a restart, and write nothing", () => {
    const home = mkdtempSync(join(tmpdir(), "sypi-override-"));
    homes.push(home);
    const overrides = resolveOverrides(SETTINGS, [
      { id: "runtime.commandApproval", raw: "auto-approve" },
    ]);
    const settings = new Settings({ registry: SETTINGS, home, overrides });
    expect(settings.get(commandApproval)).toBe("auto-approve");
    expect(settings.effective(commandApproval).source.layer).toBe("live");
    expect(settings.pendingRestart).toEqual([]);
    expect(readdirSync(home)).toEqual([]);
    expect(new Settings({ registry: SETTINGS, home }).get(commandApproval)).toBe("always-ask");
  });

  it("run each value through the setting's own parser, by the setting's type", () => {
    const resolved = resolveOverrides(SETTINGS, [
      { id: "quit.printResume", raw: "false" },
      { id: "quit.dialogWidth", raw: "80" },
      { id: "quit.title", raw: "Leave?" },
    ]);
    expect([...resolved]).toEqual([
      ["quit.printResume", false],
      ["quit.dialogWidth", 80],
      ["quit.title", "Leave?"],
    ]);
    expect(() =>
      resolveOverrides(SETTINGS, [{ id: "quit.printResume", raw: "maybe" }]),
    ).toThrowError(/must be true or false/u);
    expect(() => resolveOverrides(SETTINGS, [{ id: "quit.dialogWidth", raw: "5" }])).toThrowError(
      /quit.dialogWidth must be a whole number/u,
    );
    expect(() => resolveOverrides(SETTINGS, [{ id: "no.such", raw: "1" }])).toThrowError(
      UsageError,
    );
  });

  it("refuse a sensitive setting whose scopes do not include live", () => {
    expect(() =>
      resolveOverrides(SETTINGS, [{ id: "runtime.allowCommands", raw: "/bin/sh" }]),
    ).toThrowError(/cannot be set for one run/u);
  });

  it("warn loudly only for approve-all, and say no command asks, deletes included", () => {
    expect(warn("always-ask")).toEqual([]);
    expect(warn("auto-approve")).toEqual([]);
    expect(warn("approve-all").join("")).toMatch(
      /WARNING.*no command asks first, including commands that delete or overwrite files/u,
    );
    expect(warn("approve-all").join("")).toMatch(/Only critical commands still ask/u);
  });
});
