import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import type * as Path from "node:path";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { installedOf } from "../src/local.ts";

// Windows separates GOPATH with `;`, and every entry holds a colon after its drive letter.
vi.mock("node:path", async (original) => ({
  ...(await original<typeof Path>()),
  delimiter: ";",
}));

const root = mkdtempSync(join(tmpdir(), "sypi-gopath-"));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("reads the first entry of a GOPATH whole when its name holds a colon", () => {
  const first = join(root, "c:go");
  const module = join(first, "pkg", "mod", "example.com", "m@v1.0.0");
  mkdirSync(module, { recursive: true });
  const subject = { ecosystem: "go", name: "example.com/m", range: "v1.0.0", dir: root } as const;
  const env = { home: root, vars: { GOPATH: `${first};${join(root, "other")}` } };
  expect(installedOf(subject, root, env)?.dir).toBe(module);
});
