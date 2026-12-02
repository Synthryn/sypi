import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { Backend, configuration } from "../src/backend.ts";
import { DEFAULT_LIMITS } from "../src/limits.ts";

it("configured external stdio server responds, and cancellation kills a pending request process", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-cancel-")));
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
  try {
    const controller = new AbortController();
    expect(
      await backend.invoke("symbols", { language: "rust", query: "control" }, controller.signal),
    ).toMatchObject([{ name: "control" }]);
    const pending = backend
      .invoke("references", { language: "rust", file: "main.rs", position: 3 }, controller.signal)
      .catch((error: unknown) => error);
    // Poll: fs.watch can drop events under heavy host load; the marker file is the authority.
    let pids: number[] | undefined;
    while (!pids) {
      try {
        pids = JSON.parse(readFileSync(marker, "utf8")) as number[];
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    expect(pids).toHaveLength(2);
    expect(pids.every((pid) => pid > 0)).toBe(true);
    controller.abort();
    expect(await pending).toMatchObject({ message: "Cancelled; server terminated" });
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u);
    await expect(
      backend.invoke("symbols", { language: "rust", query: "control" }, controller.signal),
    ).rejects.toThrow("Cancelled");
  } finally {
    await backend.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});

it("a request the server never answers is retired after requestTimeoutSeconds", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-timeout-")));
  writeFileSync(join(workspace, "main.rs"), "fn main() {}\n");
  const backend = new Backend({
    workspace,
    servers: {
      rust: {
        command: process.execPath,
        args: [
          fileURLToPath(new URL("./fixtures/server.mjs", import.meta.url)),
          join(workspace, "pending"),
        ],
      },
    },
  });
  try {
    const limits = { ...DEFAULT_LIMITS, requestTimeoutSeconds: 0.5 };
    expect(
      await backend.invoke(
        "symbols",
        { language: "rust", query: "control" },
        new AbortController().signal,
        limits,
      ),
    ).toMatchObject([{ name: "control" }]);
    const started = Date.now();
    await expect(
      backend.invoke(
        "references",
        { language: "rust", file: "main.rs", position: 3 },
        new AbortController().signal,
        limits,
      ),
    ).rejects.toThrow("Cancelled; server terminated");
    expect(Date.now() - started).toBeLessThan(10000);
  } finally {
    await backend.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});

it("accepts well-formed plugin settings and refuses malformed ones with the reason", () => {
  const servers = { rust: { command: "rls", args: ["--stdio"] } };
  expect(configuration({ workspace: "/w", servers })).toEqual({ workspace: "/w", servers });
  expect(configuration({ workspace: "/w" })).toEqual({ workspace: "/w" });
  expect(() => configuration(null)).toThrow("workspace folder");
  expect(() => configuration({ workspace: "" })).toThrow("workspace folder");
  expect(() => configuration({ workspace: "/w", servers: [] })).toThrow("servers must be");
  expect(() => configuration({ workspace: "/w", servers: { rust: { command: "x" } } })).toThrow(
    'server "rust"',
  );
});

it("answers a language server's own request that uses a string id, so initialize completes", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-ask-")));
  writeFileSync(join(workspace, "main.rs"), "fn main() {}\n");
  const backend = new Backend({
    workspace,
    servers: {
      rust: {
        command: process.execPath,
        args: [
          fileURLToPath(new URL("./fixtures/server.mjs", import.meta.url)),
          join(workspace, "unused"),
          "--ask-first",
        ],
      },
    },
  });
  try {
    expect(
      await backend.invoke(
        "symbols",
        { language: "rust", query: "control" },
        new AbortController().signal,
      ),
    ).toMatchObject([{ name: "control" }]);
  } finally {
    await backend.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});
