import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const shellPolicySource = await readFile(
  new URL("../src/catalogue/shell-policy.ts", import.meta.url),
  "utf8",
);

describe("@sytui/ui responsive shell boundary", () => {
  it("keeps the responsive policy inside the UI runtime", () => {
    expect(shellPolicySource).not.toContain("@sytui/primitives");
  });
});
