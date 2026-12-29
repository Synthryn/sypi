import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const run = promisify(execFile);
const script = resolve("packaging/install.ps1");

// Both shells a person may have: Windows PowerShell, which every Windows ships, and PowerShell 7.
describe.skipIf(process.platform !== "win32").each(["powershell", "pwsh"])(
  "install.ps1 (%s)",
  (shell) => {
    let home = "";
    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), "sypi-ps1-"));
    });
    afterEach(() => rmSync(home, { recursive: true, force: true }));

    const install = (prefix: string, ...args: string[]) =>
      run(shell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args], {
        env: { ...process.env, SYPI_PREFIX: prefix },
      }).then(
        () => ({ failed: false, text: "" }),
        // PowerShell wraps an error to the console width, anywhere in a word.
        (error: { stderr: string }) => ({
          failed: true,
          text: error.stderr.replace(/\r?\n/gu, ""),
        }),
      );

    it("stops before touching the prefix while there is no Windows release", async () => {
      const prefix = join(home, "prefix");
      const ran = await install(prefix);
      expect(ran.failed).toBe(true);
      expect(ran.text).toContain("Nothing was changed");
      expect(existsSync(prefix)).toBe(false);
    });

    it.each([
      [["-Version", "https://example.com/sypi.tgz"], "is not a version"],
      [["-Channel", "stable"], "unknown channel"],
    ])("refuses %j", async (args, why) => {
      const ran = await install(join(home, "prefix"), ...args);
      expect(ran.failed).toBe(true);
      expect(ran.text).toContain(why);
    });

    it("refuses a relative prefix", async () => {
      const ran = await install("prefix");
      expect(ran.failed).toBe(true);
      expect(ran.text).toContain("must be an absolute path");
    });
  },
);
