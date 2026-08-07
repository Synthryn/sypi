import { Type } from "typebox";
import { describe, expect, test } from "vitest";
import { typeboxSchemaToMcpInputSchema } from "../src/core/mcp/typebox-to-json-schema.ts";
import { createAllToolDefinitions } from "../src/core/tools/index.ts";

const definitions = createAllToolDefinitions(process.cwd());

describe("typeboxSchemaToMcpInputSchema", () => {
  test("maps a plain object schema to an MCP input schema", () => {
    const schema = typeboxSchemaToMcpInputSchema(definitions.read.parameters);
    expect(schema.type).toBe("object");
    expect(schema.required).toEqual(["path"]);
    expect(schema.properties).toEqual(
      expect.objectContaining({
        path: expect.objectContaining({ type: "string" }),
      }),
    );
    expect(schema.properties?.["path"]).toHaveProperty("description");
  });

  test("keeps optional fields out of required", () => {
    const schema = typeboxSchemaToMcpInputSchema(definitions.read.parameters);
    expect(schema.required).toEqual(["path"]);
    expect(schema.properties).toHaveProperty("offset");
    expect(schema.properties).toHaveProperty("limit");
  });

  test("maps every exposed tool with an object-typed schema", () => {
    for (const name of ["read", "bash", "edit", "write", "grep", "find", "ls"] as const) {
      const schema = typeboxSchemaToMcpInputSchema(definitions[name].parameters);
      expect(schema.type, name).toBe("object");
    }
  });

  test("re-roots the edit union under an object type with branches preserved", () => {
    const schema = typeboxSchemaToMcpInputSchema(definitions.edit.parameters);
    expect(schema.type).toBe("object");
    expect(schema.anyOf).toHaveLength(2);
    for (const branch of schema.anyOf ?? []) {
      expect(branch.type).toBe("object");
      expect(branch.required).toBeDefined();
    }
  });

  test("bash schema requires command", () => {
    const schema = typeboxSchemaToMcpInputSchema(definitions.bash.parameters);
    expect(schema.required).toEqual(["command"]);
    expect(schema.properties?.["command"]).toHaveProperty("description");
  });

  test("write schema requires path and content", () => {
    const schema = typeboxSchemaToMcpInputSchema(definitions.write.parameters);
    expect(schema.required).toEqual(["path", "content"]);
  });

  test("rejects a non-object schema root", () => {
    expect(() => typeboxSchemaToMcpInputSchema(Type.String())).toThrow(
      /MCP tool parameters must declare an object schema/,
    );
  });
});
