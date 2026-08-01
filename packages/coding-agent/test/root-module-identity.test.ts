import { describe, expect, it } from "vitest";
import { resetToolAuthority as packageResetToolAuthority } from "@synthryn/sypi-coding-agent";
import { resetToolAuthority as sourceResetToolAuthority } from "../src/index.ts";

describe("package test runner module identity", () => {
  it("resolves the public package and workspace source to one authority singleton", () => {
    expect(packageResetToolAuthority).toBe(sourceResetToolAuthority);
  });
});
