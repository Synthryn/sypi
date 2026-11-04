import { mkdtempSync, readFileSync, realpathSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { expect, it } from "vitest";
import { Backend } from "../src/backend.ts";

it("configured external stdio server responds, and cancellation kills a pending request process", async () => {
  const workspace = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-code-cancel-")));
  const marker = join(workspace, "pending");
  writeFileSync(join(workspace, "main.rs"), "fn main() {}\n");
  const backend = new Backend({
    workspace,
    servers: {
      rust: {
        command: process.execPath,
        args: [fileURLToPath(new URL("./fixtures/server.mjs", import.meta.url)), marker],
      },
    },
  });
  const watcher = watch(workspace);
  try {
    const controller = new AbortController();
    expect(
      await backend.invoke("symbols", { language: "rust", query: "control" }, controller.signal),
    ).toMatchObject([{ name: "control" }]);
    const changed = once(watcher, "change");
    const pending = backend
      .invoke("references", { language: "rust", file: "main.rs", position: 3 }, controller.signal)
      .catch((error: unknown) => error);
    await changed;
    const pids = JSON.parse(readFileSync(marker, "utf8")) as number[];
    expect(pids).toHaveLength(2);
    expect(pids.every((pid) => pid > 0)).toBe(true);
    controller.abort();
    expect(await pending).toMatchObject({ message: "Cancelled; server terminated" });
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u);
    await expect(
      backend.invoke("symbols", { language: "rust", query: "control" }, controller.signal),
    ).rejects.toThrow("Cancelled");
  } finally {
    watcher.close();
    await backend.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});
