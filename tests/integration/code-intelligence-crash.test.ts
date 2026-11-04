import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { Backend } from "../../plugins/code-intelligence/src/backend.ts";

function pidOf(symbols: unknown): number {
  const pid: unknown = Array.isArray(symbols) ? symbols[0]?.pid : undefined;
  if (typeof pid !== "number") throw new Error("Fixture symbol omitted its server pid");
  return pid;
}

it("a crashed language server fails its pending request and the next request starts a fresh owned server", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-crash-")));
  writeFileSync(join(workspace, "main.rs"), "fn main() {}\n");
  const backend = new Backend({
    workspace,
    servers: {
      rust: {
        command: process.execPath,
        args: [fileURLToPath(new URL("../fixtures/crashing-lsp-server.mjs", import.meta.url))],
      },
    },
  });
  try {
    const signal = new AbortController().signal;
    const firstPid = pidOf(
      await backend.invoke("symbols", { language: "rust", query: "control" }, signal),
    );
    await expect(
      backend.invoke("references", { language: "rust", file: "main.rs", position: 3 }, signal),
    ).rejects.toThrow("Language server exited");
    expect(() => process.kill(firstPid, 0)).toThrow(/ESRCH/u);
    const secondPid = pidOf(
      await backend.invoke("symbols", { language: "rust", query: "control" }, signal),
    );
    expect(secondPid).not.toBe(firstPid);
    expect(() => process.kill(secondPid, 0)).not.toThrow();
  } finally {
    await backend.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});
