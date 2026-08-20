import { describe, expect, it } from "vitest";
import type { PackageBoundary } from "../src/index.ts";

type IsNever<Value> = [Value] extends [never] ? true : false;

describe("@sytui/ui", () => {
  it("keeps the placeholder boundary uninhabited until the UI contract lands", () => {
    const boundaryIsUninhabited: IsNever<PackageBoundary> = true;
    expect(boundaryIsUninhabited).toBe(true);
  });
});
