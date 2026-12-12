import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AgentRuntime } from "../../../../../packages/runtime/src/providers/antigravity/agent.ts";

const FAKE = fileURLToPath(new URL("../../acp/fake-agent.fixture.mjs", import.meta.url));
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function installed(config: object): AgentRuntime {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-agent-"));
  roots.push(root);
  mkdirSync(join(root, "1.0.0"), { recursive: true });
  const program = join(root, "1.0.0", "agent.sh");
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$1"\n`);
  chmodSync(program, 0o755);
  writeFileSync(
    join(root, "install.json"),
    JSON.stringify({
      version: "1.0.0",
      cmd: "./agent.sh",
      args: [JSON.stringify(config)],
      sha256: "0".repeat(64),
      sourceUrl: "https://dl.google.com/agent.zip",
    }),
  );
  return new AgentRuntime(root, "Agent", { fetcher: fetch });
}

describe("the live agent sessions", () => {
  it("never closes a session that is in the middle of a turn to stay under the cap", async () => {
    const runtime = installed({ steps: [{ untilCancelled: true }] });
    const controller = new AbortController();
    try {
      const ask = (key: string) =>
        runtime.session({
          key,
          cwd: process.cwd(),
          model: "gemini-test",
          signal: controller.signal,
        });
      const first = await ask("s0");
      const sink = { text() {}, thought() {}, toolCall() {}, toolUpdate() {} };
      const host = {
        permission: () => Promise.resolve(false),
        readText: () => Promise.reject(new Error("no")),
        writeText: () => Promise.reject(new Error("no")),
        runCommand: () => Promise.reject(new Error("no")),
      };
      const running = first.connection.prompt(
        first.sessionId,
        "work",
        sink,
        host,
        controller.signal,
      );
      for (const key of ["s1", "s2", "s3", "s4", "s5"]) await ask(key);
      expect(first.connection.alive).toBe(true);
      controller.abort();
      await running;
    } finally {
      runtime.closeAll();
    }
  }, 30_000);

  it("keeps the fifth session alive when four others are busy", async () => {
    const runtime = installed({ steps: [{ untilCancelled: true }] });
    const controller = new AbortController();
    try {
      const ask = (key: string) =>
        runtime.session({
          key,
          cwd: process.cwd(),
          model: "gemini-test",
          signal: controller.signal,
        });
      // Every handed-out session is leased, so four unfinished turns are busy.
      const busy = [];
      for (const key of ["s0", "s1", "s2", "s3"]) busy.push(await ask(key));
      const fifth = await ask("s4");
      expect(fifth.connection.alive).toBe(true);
      expect(busy).toHaveLength(4);
      expect(busy.every((session) => session.connection.alive)).toBe(true);
      fifth.end();
      for (const session of busy) session.end();
    } finally {
      runtime.closeAll();
    }
  }, 30_000);

  it("does not close a session another handout races with before its prompt starts", async () => {
    const runtime = installed({ steps: [{ untilCancelled: true }] });
    const controller = new AbortController();
    try {
      const ask = (key: string) =>
        runtime.session({
          key,
          cwd: process.cwd(),
          model: "gemini-test",
          signal: controller.signal,
        });
      const first = await ask("s0");
      const rest = await Promise.all(["s1", "s2", "s3", "s4", "s5"].map(ask));
      expect(first.connection.alive).toBe(true);
      expect(rest).toHaveLength(5);
      expect(rest.every((session) => session.connection.alive)).toBe(true);
      first.end();
      for (const session of rest) session.end();
      // Once idle, the next handout trims back to the cap, oldest first.
      const last = await ask("s6");
      expect(first.connection.alive).toBe(false);
      last.end();
    } finally {
      runtime.closeAll();
    }
  }, 30_000);
});
