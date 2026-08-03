import { describe, expect, it } from "vitest";
import { PermissionGuardStore } from "../src/core/permission-guard-store.ts";

describe("permission guard store", () => {
  it("reads only validated configs and fails safe on malformed state", () => {
    let raw = '{"disabled":["rm-root"]}';
    const store = new PermissionGuardStore({ directory: () => "/state", readText: () => raw });
    expect(store.load("personal")).toEqual({ disabled: ["rm-root"] });
    raw = "[]";
    expect(store.load("personal")).toEqual({});
    expect(() => store.path("../escape")).toThrow("invalid permission ruleset name");
  });
});
