import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { realPath } from "../../packages/protocol/src/real-path.ts";
import { broadRootWarning } from "../../packages/runtime/src/context/added-root-policy.ts";
import { addWorkspaceDirectory } from "../../packages/runtime/src/context/workspace-directories.ts";

describe.runIf(process.platform === "win32")("folders added to a workspace on Windows", () => {
  let base: string;
  let context: { workspace: string; stateDirectory: string };
  beforeAll(() => {
    base = realPath(mkdtempSync(join(tmpdir(), "sypi-added-")));
    context = { workspace: join(base, "work"), stateDirectory: join(base, "state") };
    mkdirSync(context.workspace);
    mkdirSync(context.stateDirectory);
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it("refuses a network spelling of a local folder", async () => {
    const drive = (process.env["SystemRoot"] ?? "C:\\Windows").slice(0, 1);
    const unc = `\\\\localhost\\${drive}$\\Windows`;
    await expect(addWorkspaceDirectory([], unc, context)).resolves.toContain("network (UNC)");
  });

  it("warns about system folders whatever case they are spelled in", () => {
    const system = process.env["SystemRoot"] ?? "C:\\Windows";
    for (const env of [{ SystemRoot: system.toUpperCase() }, { SystemRoot: system.toLowerCase() }])
      expect(broadRootWarning(join(realPath(system), "System32"), { ...context, env })).toContain(
        "system directory",
      );
    // The temporary workspace lies under the profiles folder, which would be the warning instead.
    const elsewhere = { ...context, workspace: join(parse(realPath(system)).root, "work") };
    expect(broadRootWarning(dirname(realPath(homedir())).toUpperCase(), elsewhere)).toContain(
      "system directory",
    );
  });
});
