import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isBypass, logBypass, stripBypass, wrapBash } from "../../../core/rtk.ts";
import { createHarness } from "../../../test/harness.ts";

describe("core/rtk", () => {
  it("rewrites simple commands through rtk", () => {
    expect(wrapBash("git status")).toBe("rtk git status");
    expect(wrapBash("  ls -la")).toBe("rtk ls -la");
  });

  it("leaves rtk, bypass, and compound shell commands untouched", () => {
    expect(wrapBash("rtk git status")).toBe("rtk git status");
    expect(wrapBash("NORTK git status")).toBe("NORTK git status");
    expect(wrapBash("git status | head")).toBe("git status | head");
    expect(wrapBash("cd /tmp && ls")).toBe("cd /tmp && ls");
    expect(wrapBash("echo $(date)")).toBe("echo $(date)");
    expect(wrapBash("export FOO=1")).toBe("export FOO=1");
  });

  it("detects and strips the NORTK bypass prefix", () => {
    expect(isBypass("NORTK git push")).toBe(true);
    expect(isBypass("git push")).toBe(false);
    expect(stripBypass("NORTK git push")).toBe("git push");
  });

  it("logs bypasses under the state logs directory", () => {
    const h = createHarness();
    logBypass("NORTK git push");
    const log = join(h.home, "logs", "rtk-bypass.log");
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("NORTK git push");
  });

  it("wraps through an explicit non-default binary", () => {
    expect(wrapBash("git status", "rtkx")).toBe("rtkx git status");
    expect(wrapBash("rtkx git status", "rtkx")).toBe("rtkx git status");
    expect(wrapBash("rtk git status", "rtkx")).toBe("rtkx rtk git status");
  });

  it("detects and strips an explicit non-default bypass prefix", () => {
    const prefix = /^\s*SKIPRTK\s+/;
    expect(isBypass("SKIPRTK git push", prefix)).toBe(true);
    expect(isBypass("git push", prefix)).toBe(false);
    expect(stripBypass("SKIPRTK git push", prefix)).toBe("git push");
  });
});
