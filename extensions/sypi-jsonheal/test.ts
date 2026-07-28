import { describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { healInput } from "./index.ts";
import { expectedStructuredType, healArgValue, parseLenient } from "./repair.ts";

/** Register a fake target tool so the extension can read its parameter schema. */
function registerTool(h: Harness, name: string, properties: Record<string, unknown>): void {
  h.tools.set(name, {
    name,
    description: "fake tool for schema lookup",
    parameters: { type: "object", properties },
    execute: () => Promise.resolve({ content: [] }),
  });
}

const editSchema = {
  edits: { type: "array" },
  path: { type: "string" },
  options: { type: "object" },
};

describe("parseLenient", () => {
  it("parses well-formed JSON exactly like JSON.parse", () => {
    expect(parseLenient('{"a":1,"b":[true,null,"x"]}')).toEqual({
      ok: true,
      value: { a: 1, b: [true, null, "x"] },
    });
  });

  it("closes a truncated array, keeping non-empty partials and dropping empty fragments", () => {
    // Second object keeps its parsed `oldText`; the dangling `newText` key is dropped.
    expect(parseLenient('[{"oldText":"a","newText":"b"},{"oldText":"c","newText"')).toEqual({
      ok: true,
      value: [{ oldText: "a", newText: "b" }, { oldText: "c" }],
    });
    // A bare truncated key yields an empty `{}` fragment, which is dropped entirely.
    expect(parseLenient('[{"oldText":"a","newText":"b"},{"oldText"')).toEqual({
      ok: true,
      value: [{ oldText: "a", newText: "b" }],
    });
  });

  it("closes an unterminated string, returning its partial content", () => {
    expect(parseLenient('{"path":"src/foo.ts')).toEqual({
      ok: true,
      value: { path: "src/foo.ts" },
    });
  });

  it("tolerates trailing commas", () => {
    expect(parseLenient("[1,2,3,]")).toEqual({ ok: true, value: [1, 2, 3] });
    expect(parseLenient('{"a":1,}')).toEqual({ ok: true, value: { a: 1 } });
  });

  it("accepts single quotes and unquoted keys", () => {
    expect(parseLenient("{key:'value'}")).toEqual({ ok: true, value: { key: "value" } });
  });

  it("maps Python-flavored literals weak models emit", () => {
    expect(parseLenient('{"a":True,"b":False,"c":None}')).toEqual({
      ok: true,
      value: { a: true, b: false, c: null },
    });
  });

  it("reports failure when nothing parseable is present", () => {
    expect(parseLenient("   ")).toEqual({ ok: false });
    expect(parseLenient("")).toEqual({ ok: false });
  });
});

describe("expectedStructuredType", () => {
  it("reads the direct type keyword", () => {
    expect(expectedStructuredType({ type: "array" })).toBe("array");
    expect(expectedStructuredType({ type: "object" })).toBe("object");
    expect(expectedStructuredType({ type: "string" })).toBeUndefined();
  });

  it("infers from items / properties and unwraps unions", () => {
    expect(expectedStructuredType({ items: { type: "string" } })).toBe("array");
    expect(expectedStructuredType({ properties: {} })).toBe("object");
    expect(expectedStructuredType({ anyOf: [{ type: "null" }, { type: "array" }] })).toBe("array");
  });

  it("returns undefined for a non-object schema", () => {
    expect(expectedStructuredType(undefined)).toBeUndefined();
    expect(expectedStructuredType("string")).toBeUndefined();
  });
});

describe("healArgValue", () => {
  it("unwraps a cleanly double-encoded array", () => {
    expect(healArgValue('[{"a":1}]', "array")).toEqual([{ a: 1 }]);
  });

  it("REFUSES a truncated array string (would silently apply a partial op)", () => {
    // Ends mid-string, not with `]` — cut off, so never heal/apply it.
    expect(healArgValue('[{"oldText":"a"', "array")).toBeUndefined();
  });

  it("still heals a complete-but-malformed array (trailing comma)", () => {
    // Ends with `]`, so it's complete — lenient repair of the trailing comma is safe.
    expect(healArgValue("[1,2,]", "array")).toEqual([1, 2]);
  });

  it("leaves a non-JSON-shaped string alone", () => {
    expect(healArgValue("just some prose", "array")).toBeUndefined();
  });

  it("refuses when the parsed structure is the wrong shape", () => {
    // schema wants an array but the string is an object literal — do not swap types
    expect(healArgValue('{"a":1}', "array")).toBeUndefined();
  });
});

describe("expectedStructuredType (union safety)", () => {
  it("does NOT heal a slot whose union also permits a string", () => {
    // string|object: a raw string is already valid, so the slot is ambiguous.
    expect(
      expectedStructuredType({ anyOf: [{ type: "string" }, { type: "object" }] }),
    ).toBeUndefined();
    expect(
      expectedStructuredType({ oneOf: [{ type: "array" }, { type: "string" }] }),
    ).toBeUndefined();
  });
  it("heals a fully-structural union", () => {
    expect(expectedStructuredType({ anyOf: [{ type: "object" }, { type: "array" }] })).toBe(
      "object",
    );
  });
});

describe("jsonheal extension (tool_call seam)", () => {
  it("unwraps a cleanly double-encoded array argument", async () => {
    const h = createHarness();
    await h.load(extension);
    registerTool(h, "edit", editSchema);
    const input: Record<string, unknown> = {
      path: "a.ts",
      edits: '[{"oldText":"x","newText":"y"}]',
    };
    const block = await h.emitToolCall({ toolName: "edit", toolCallId: "c1", input });
    expect(block).toBeUndefined(); // never blocks
    expect(input["edits"]).toEqual([{ oldText: "x", newText: "y" }]);
    expect(input["path"]).toBe("a.ts"); // string arg untouched
  });

  it("leaves a TRUNCATED structural argument untouched (no partial-apply)", async () => {
    const h = createHarness();
    await h.load(extension);
    registerTool(h, "edit", editSchema);
    const truncated = '[{"oldText":"a","newText":"b"},{"oldText"'; // cut off, no closing ]
    const input: Record<string, unknown> = { edits: truncated };
    await h.emitToolCall({ toolName: "edit", toolCallId: "c2", input });
    // Refused → the model gets its own malformed arg back and the call fails
    // cleanly, rather than silently executing only the first (complete) edit.
    expect(input["edits"]).toBe(truncated);
  });

  it("unwraps a double-encoded object argument", async () => {
    const h = createHarness();
    await h.load(extension);
    registerTool(h, "edit", editSchema);
    // Complete (closed `}`) but malformed: single quotes + Python True. Not
    // truncated, so it heals — unlike the truncated case above which is refused.
    const input: Record<string, unknown> = { options: "{'deep': True}" };
    await h.emitToolCall({ toolName: "edit", toolCallId: "c3", input });
    expect(input["options"]).toEqual({ deep: true });
  });

  it("leaves an already-valid structural argument untouched", async () => {
    const h = createHarness();
    await h.load(extension);
    registerTool(h, "edit", editSchema);
    const original = [{ oldText: "x", newText: "y" }];
    const input: Record<string, unknown> = { edits: original };
    await h.emitToolCall({ toolName: "edit", toolCallId: "c4", input });
    expect(input["edits"]).toBe(original); // same reference — never rewritten
  });

  it("never corrupts a genuine string argument that starts with a brace", async () => {
    const h = createHarness();
    await h.load(extension);
    registerTool(h, "write", { content: { type: "string" }, path: { type: "string" } });
    const css = "{ margin: 0; padding: 0 }"; // valid CSS, invalid JSON, schema type string
    const input: Record<string, unknown> = { path: "x.css", content: css };
    await h.emitToolCall({ toolName: "write", toolCallId: "c5", input });
    expect(input["content"]).toBe(css); // schema-guarded: string prop is never healed
  });

  it("passes an unrepairable structural argument through unchanged", async () => {
    const h = createHarness();
    await h.load(extension);
    registerTool(h, "edit", editSchema);
    const garbage = "definitely not json";
    const input: Record<string, unknown> = { edits: garbage };
    await h.emitToolCall({ toolName: "edit", toolCallId: "c6", input });
    expect(input["edits"]).toBe(garbage);
  });

  it("fails open when the tool has no discoverable schema", async () => {
    const h = createHarness();
    await h.load(extension);
    // No tool registered for "mystery" — nothing safe to do, pass through.
    const input: Record<string, unknown> = { edits: '[{"a":1}]' };
    const block = await h.emitToolCall({ toolName: "mystery", toolCallId: "c7", input });
    expect(block).toBeUndefined();
    expect(input["edits"]).toBe('[{"a":1}]');
  });

  it("healInput reports whether anything changed", () => {
    const properties = { edits: { type: "array" } };
    const changed: Record<string, unknown> = { edits: "[1,2]" };
    expect(healInput(changed, properties)).toBe(true);
    expect(changed["edits"]).toEqual([1, 2]);

    const untouched: Record<string, unknown> = { edits: [1, 2] };
    expect(healInput(untouched, properties)).toBe(false);
  });
});
