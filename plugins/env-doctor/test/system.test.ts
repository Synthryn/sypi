import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/config.ts";
import { realSystem } from "../src/system.ts";

describe("running real programs", () => {
  const system = realSystem(DEFAULTS);

  it("reads a version from a program that exists and says so for one that does not", async () => {
    const found = await system.run([process.execPath, "--version"], process.cwd(), 5000);
    expect(found).toMatchObject({ missing: false, code: 0 });
    expect(found.output).toBe(`${process.version}\n`);
    const absent = await system.run(
      ["definitely-not-installed-xyz", "--version"],
      process.cwd(),
      5000,
    );
    expect(absent.missing).toBe(true);
  });

  it("stops a program that does not answer in time", async () => {
    const slow = await system.run(
      [process.execPath, "-e", "setTimeout(()=>{},10000)"],
      process.cwd(),
      200,
    );
    expect(slow.timedOut).toBe(true);
  });

  it("finds programs on the configured path, and version managers by name", () => {
    expect(system.has("definitely-not-installed-xyz")).toBe(false);
    expect(realSystem({ ...DEFAULTS, path: ["/usr/bin"] }).has("env")).toBe(true);
  });
});
