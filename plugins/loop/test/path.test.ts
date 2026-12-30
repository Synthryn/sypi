import type * as Path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { childEnv } from "../src/check.ts";

// Windows separates PATH with `;`, and every entry holds a colon after its drive letter.
vi.mock("node:path", async (original) => ({
  ...(await original<typeof Path>()),
  delimiter: ";",
}));
afterEach(() => vi.unstubAllEnvs());

it("keeps the drive letters of a Windows PATH for the program it runs", () => {
  vi.stubEnv("PATH", "C:\\tools;D:\\bin");
  expect(childEnv().PATH.split(";").slice(0, 2)).toEqual(["C:\\tools", "D:\\bin"]);
});
