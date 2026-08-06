import { describe, expect, it } from "vitest";
import { normalizeToolParameters } from "../src/utils/tool-parameters.ts";

const replaceMember = {
  type: "object",
  properties: { oldText: { type: "string" } },
  required: ["oldText"],
};

const patchMember = {
  type: "object",
  properties: { patch: { type: "string" } },
  required: ["patch"],
};

describe("normalizeToolParameters", () => {
  it("annotates an object-member union without a top-level type", () => {
    const union = { anyOf: [replaceMember, patchMember] };
    expect(normalizeToolParameters(union)).toEqual({
      anyOf: [replaceMember, patchMember],
      type: "object",
    });
  });

  it("annotates a oneOf union of object members", () => {
    const union = { oneOf: [replaceMember, patchMember] };
    expect(normalizeToolParameters(union)).toEqual({
      oneOf: [replaceMember, patchMember],
      type: "object",
    });
  });

  it("preserves sibling keys such as description", () => {
    const union = { anyOf: [replaceMember, patchMember], description: "pick a kind" };
    expect(normalizeToolParameters(union)).toEqual({
      anyOf: [replaceMember, patchMember],
      description: "pick a kind",
      type: "object",
    });
  });

  it("does not mutate the input schema", () => {
    const union = { anyOf: [replaceMember, patchMember] };
    normalizeToolParameters(union);
    expect(union).toEqual({ anyOf: [replaceMember, patchMember] });
  });

  it("leaves a schema with a top-level type untouched", () => {
    const schema = { type: "object", properties: { path: { type: "string" } } };
    expect(normalizeToolParameters(schema)).toBe(schema);
  });

  it("leaves a union that mixes non-object members untouched", () => {
    const mixed = { anyOf: [{ type: "string" }, replaceMember] };
    expect(normalizeToolParameters(mixed)).toBe(mixed);
  });

  it("leaves a union whose members carry no type and no properties untouched", () => {
    const bare = { anyOf: [{ description: "unknown shape" }] };
    expect(normalizeToolParameters(bare)).toBe(bare);
  });

  it("leaves an empty union untouched", () => {
    const empty = { anyOf: [] };
    expect(normalizeToolParameters(empty)).toBe(empty);
  });

  it("leaves a non-array anyOf untouched", () => {
    const weird = { anyOf: { type: "object" } };
    expect(normalizeToolParameters(weird)).toBe(weird);
  });

  it("leaves non-object input untouched", () => {
    expect(normalizeToolParameters(undefined)).toBe(undefined);
    expect(normalizeToolParameters(null)).toBe(null);
    expect(normalizeToolParameters("object")).toBe("object");
    expect(normalizeToolParameters([{ type: "object" }])).toEqual([{ type: "object" }]);
  });

  it("treats a typeless member that declares properties as an object member", () => {
    const union = { anyOf: [{ properties: { kind: { const: "replace" } } }] };
    expect(normalizeToolParameters(union)).toEqual({
      anyOf: [{ properties: { kind: { const: "replace" } } }],
      type: "object",
    });
  });
});
