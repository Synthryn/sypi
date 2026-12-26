import { expect, it } from "vitest";
import { clipBytes, fitParts } from "../src/clip.ts";

it("gives every agent a share and marks each cut, counting bytes", () => {
  const parts = Array.from({ length: 10 }, (_, i) => `[${i}] ${"é".repeat(1800)}`);
  const joined = fitParts(parts, 24_000);
  expect(Buffer.byteLength(joined)).toBeLessThanOrEqual(24_000);
  for (let i = 0; i < 10; i++) expect(joined).toContain(`[${i}] `);
  expect(joined.match(/\[cut: \d+ of 3604 bytes shown\]/g)).toHaveLength(10);
  expect(joined).not.toContain("\uFFFD");
  expect(clipBytes("short", 100)).toBe("short");
});
