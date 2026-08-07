import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Value } from "typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionContext } from "../src/core/extensions/types.ts";
import { createEditToolDefinition, type EditToolInput } from "../src/core/tools/edit.ts";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sypi-edit-legacy-input-"));
  tempDirs.push(dir);
  return dir;
}

function prepare(
  definition: ReturnType<typeof createEditToolDefinition>,
  input: unknown,
): EditToolInput {
  if (!definition.prepareArguments)
    throw new Error("edit definition must prepare legacy arguments");
  return definition.prepareArguments(input);
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("edit tool prepareArguments", () => {
  it("keeps legacy fields out of the public schema", () => {
    const definition = createEditToolDefinition(process.cwd());
    expect(definition.parameters.anyOf).toHaveLength(2);
    for (const member of definition.parameters.anyOf) {
      expect(member.properties).not.toHaveProperty("oldText");
      expect(member.properties).not.toHaveProperty("newText");
    }
  });

  it("publishes a strict discriminated union", () => {
    const definition = createEditToolDefinition(process.cwd());
    const members = definition.parameters.anyOf;
    expect(members.map((member) => member.properties.kind.const)).toEqual(["replace", "patch"]);
    expect(members.map((member) => member.required)).toEqual([
      ["kind", "path", "edits"],
      ["kind", "patch"],
    ]);
    expect(
      Value.Check(definition.parameters, {
        kind: "replace",
        path: "file.txt",
        edits: [{ oldText: "before", newText: "after" }],
        extra: true,
      }),
    ).toBe(false);
  });

  it("folds top-level oldText/newText into edits", () => {
    const definition = createEditToolDefinition(process.cwd());
    const prepared = prepare(definition, {
      path: "file.txt",
      oldText: "before",
      newText: "after",
    });
    expect(prepared).toEqual({
      kind: "replace",
      path: "file.txt",
      edits: [{ oldText: "before", newText: "after" }],
    });
  });

  it("appends legacy replacement to existing edits", () => {
    const definition = createEditToolDefinition(process.cwd());
    const prepared = prepare(definition, {
      path: "file.txt",
      edits: [{ oldText: "a", newText: "b" }],
      oldText: "c",
      newText: "d",
    });
    expect(prepared).toEqual({
      kind: "replace",
      path: "file.txt",
      edits: [
        { oldText: "a", newText: "b" },
        { oldText: "c", newText: "d" },
      ],
    });
  });

  it("passes through valid input unchanged", () => {
    const definition = createEditToolDefinition(process.cwd());
    const input = {
      kind: "replace" as const,
      path: "file.txt",
      edits: [{ oldText: "a", newText: "b" }],
    };
    const prepared = prepare(definition, input);
    expect(prepared).toBe(input);
  });

  it("passes through non-object input unchanged", () => {
    const definition = createEditToolDefinition(process.cwd());
    expect(prepare(definition, null)).toBe(null);
    expect(prepare(definition, undefined)).toBe(undefined);
    expect(prepare(definition, "garbage")).toBe("garbage");
  });

  it("prepared args execute correctly", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "legacy.txt");
    await writeFile(filePath, "before\n", "utf8");

    const definition = createEditToolDefinition(dir);
    const prepared = prepare(definition, {
      path: "legacy.txt",
      oldText: "before",
      newText: "after",
    });

    const result = await definition.execute(
      "tool-1",
      prepared,
      undefined,
      undefined,
      {} as ExtensionContext,
    );
    expect(result.content).toEqual([
      { type: "text", text: "Successfully replaced 1 block(s) in legacy.txt." },
    ]);
    expect(await readFile(filePath, "utf8")).toBe("after\n");
  });
});

describe("edit tool stringified edits", () => {
  it("parses edits from a JSON string", () => {
    const definition = createEditToolDefinition(process.cwd());
    const prepared = prepare(definition, {
      path: "file.txt",
      edits: JSON.stringify([{ oldText: "a", newText: "b" }]),
    });
    expect(prepared).toEqual({
      kind: "replace",
      path: "file.txt",
      edits: [{ oldText: "a", newText: "b" }],
    });
  });

  it("leaves edits alone when the string is not valid JSON", () => {
    const definition = createEditToolDefinition(process.cwd());
    const prepared = prepare(definition, {
      path: "file.txt",
      edits: "not json",
    });
    expect(prepared).toEqual({
      kind: "replace",
      path: "file.txt",
      edits: "not json",
    });
  });

  it("routes a legacy patch to the patch member", () => {
    const definition = createEditToolDefinition(process.cwd());
    const prepared = prepare(definition, {
      patch: "*** Begin Patch\n*** Add File: created.txt\n+created\n*** End Patch",
    });
    expect(prepared).toEqual({
      kind: "patch",
      patch: "*** Begin Patch\n*** Add File: created.txt\n+created\n*** End Patch",
    });
  });

  it("creates a new file through the migrated edit entry point", async () => {
    const dir = await createTempDir();
    const definition = createEditToolDefinition(dir);
    const prepared = prepare(definition, {
      patch: "*** Begin Patch\n*** Add File: created.txt\n+created\n*** End Patch",
    });

    const result = await definition.execute(
      "tool-create",
      prepared,
      undefined,
      undefined,
      {} as ExtensionContext,
    );

    expect(result).not.toMatchObject({ isError: true });
    expect(await readFile(join(dir, "created.txt"), "utf8")).toBe("created\n");
  });
});
