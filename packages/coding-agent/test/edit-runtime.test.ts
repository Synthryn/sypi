import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEditToolDefinition } from "../src/index.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("strict edit runtime", () => {
  it("edits a file through the one strict edit definition", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-edit-runtime-"));
    roots.push(cwd);
    const path = join(cwd, "example.ts");
    writeFileSync(path, "export const value = 1;\n");
    const edit = createEditToolDefinition(cwd);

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
