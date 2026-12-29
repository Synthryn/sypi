import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { eventually } from "../helpers/eventually.ts";
import { Backend } from "../../plugins/code-intelligence/src/backend.ts";
import { tscExecutable } from "../../plugins/code-intelligence/src/tsc-binary.ts";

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

it("a killed TypeScript server fails the request it was serving and the next request starts a fresh one", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-tscrash-")));
  const real = tscExecutable();
  if (!real) throw new Error("The dev-installed TypeScript compiler is missing");
  writeFileSync(join(workspace, "main.ts"), "export const answer: number = 42;\n");
  // Records the process id of every server it starts, then becomes the compiler. The first one
  // stops itself before that, so it cannot answer before the test kills it.
  const wrapper = join(workspace, "tsc-wrapper.sh");
  const log = join(workspace, "pids.log");
  writeFileSync(
    wrapper,
    `#!/bin/sh\necho $$ >> '${log}'\n[ "$(wc -l < '${log}')" -eq 1 ] && kill -STOP $$\nexec '${real}' "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  const backend = new Backend({ workspace }, () => wrapper);
  const pids = () => readFileSync(log, "utf8").trim().split("\n").map(Number);
  const signal = new AbortController().signal;
  try {
    const failing = backend
      .invoke("hover", { file: "main.ts", position: 14 }, signal)
      .catch((error: unknown) => error);
    await eventually(() =>
      expect(statSync(log).size, "first server start logged").toBeGreaterThan(0),
    );
    const [server] = pids();
    if (server === undefined) throw new Error("the language server logged no process id");
    process.kill(server, "SIGKILL");
    expect(await failing).toMatchObject({ message: expect.stringContaining("exited") });
    expect(await backend.invoke("hover", { file: "main.ts", position: 14 }, signal)).toMatchObject({
      contents: { value: expect.stringContaining("answer") },
    });
    const all = pids();
    expect(all).toHaveLength(2);
    expect(all[1]).not.toBe(all[0]);
  } finally {
    await backend.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});
