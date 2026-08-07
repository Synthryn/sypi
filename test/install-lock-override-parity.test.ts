/**
 * The coding-agent package and its installer lockfile root carry identical
 * `overrides` blocks. They are intentionally duplicated — the installer must
 * resolve the same dependency graph the published package gets — so a
 * divergence between them is a deliberate decision, never an accident. If one
 * block legitimately needs to differ, change both knowingly and record why.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CODING_AGENT = "packages/coding-agent/package.json";
const INSTALL_LOCK = "packages/coding-agent/install-lock/package.json";

function overridesOf(relativePath: string): unknown {
  const manifest: unknown = JSON.parse(readFileSync(join(ROOT, relativePath), "utf8"));
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`${relativePath} must be a JSON object`);
  }
  return (manifest as Record<string, unknown>)["overrides"];
}

describe("install-lock override parity", () => {
  it("keeps the coding-agent overrides identical to the installer's", () => {
    const codingAgent = overridesOf(CODING_AGENT);
    const installLock = overridesOf(INSTALL_LOCK);
    expect(installLock, `${INSTALL_LOCK} must carry an overrides block`).toBeDefined();
    expect(
      codingAgent,
      `${CODING_AGENT} and ${INSTALL_LOCK} overrides drifted apart — ` +
        "change the duplicated block together or split it deliberately",
    ).toEqual(installLock);
  });
});
