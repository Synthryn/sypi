import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { registerStrictEditRuntime, type createEditToolDefinition } from "../src/index.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("strict edit runtime", () => {
  it("registers one strict edit definition into a zero-extension host", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-edit-runtime-"));
    roots.push(cwd);
    const path = join(cwd, "example.ts");
    writeFileSync(path, "export const value = 1;\n");
    const tools: Array<ReturnType<typeof createEditToolDefinition>> = [];

    registerStrictEditRuntime({ registerTool: (tool) => tools.push(tool) }, cwd);

    expect(tools).toHaveLength(1);
    const edit = tools[0];
    if (edit === undefined) throw new Error("strict edit runtime did not register a tool");
    expect(edit.name).toBe("edit");
    await edit.execute(
      "test",
      {
        kind: "replace",
        path: "example.ts",
        edits: [{ oldText: "value = 1", newText: "value = 2" }],
      },
      undefined,
      undefined,
      {} as never,
    );

    expect(readFileSync(path, "utf8")).toBe("export const value = 2;\n");
  });
});
