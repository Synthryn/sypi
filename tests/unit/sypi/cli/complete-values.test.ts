import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { run } from "../../../../apps/sypi/src/cli/complete-values.ts";

const printed = async (args: string[]): Promise<{ code: number; out: string }> => {
  let out = "";
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (text: string) => ((out += text), true);
  try {
    return { code: await run(args), out };
  } finally {
    process.stdout.write = write;
  }
};

it("lists themes and model roles one per line, and nothing for a state with no sessions", async () => {
  const home = mkdtempSync(join(tmpdir(), "sypi-complete-"));
  const previous = process.env["SYPI_HOME"];
  process.env["SYPI_HOME"] = home;
  try {
    const themes = await printed(["themes"]);
    expect(themes.code).toBe(0);
    expect(themes.out.split("\n")).toContain("synthryn");
    expect((await printed(["models"])).out.split("\n")).toContain("fast");
    expect(await printed(["profiles"])).toEqual({ code: 0, out: "" });
    expect(await printed(["sessions", "--state-directory", join(home, "none")])).toEqual({
      code: 0,
      out: "",
    });
    expect(await printed(["bogus"])).toEqual({ code: 0, out: "" });
  } finally {
    if (previous === undefined) delete process.env["SYPI_HOME"];
    else process.env["SYPI_HOME"] = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
