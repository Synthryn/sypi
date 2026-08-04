import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import scratch, {
  keepOnExit,
  resolveInDir,
  scratchContextMessage,
  scratchDir,
  sessionKey,
  sweepScratch,
  ttlDays,
} from "./index.js";

const DAY_MS = 86_400_000;
let harness: Harness;

beforeEach(() => {
  harness = createHarness();
});

afterEach(() => {
  delete process.env["SYPI_SCRATCH_TTL_DAYS"];
  delete process.env["SYPI_SCRATCH_KEEP"];
  harness.cleanup();
});

describe("sypi-scratch", () => {
  it("uses scoped settings and environment only for TTL", () => {
    expect(ttlDays(harness.ctx)).toBe(7);
    harness.scopedSettings.set("scratch", { ttlDays: 3 });
    expect(ttlDays(harness.ctx)).toBe(3);
    process.env["SYPI_SCRATCH_TTL_DAYS"] = "5";
    expect(ttlDays(harness.ctx)).toBe(5);
    process.env["SYPI_SCRATCH_TTL_DAYS"] = "bad";
    expect(ttlDays(harness.ctx)).toBe(3);
  });

  it("rejects paths outside session directory", () => {
    const base = scratchDir("base");
    expect(resolveInDir(base, "nested/a.txt")).toBe(join(base, "nested", "a.txt"));
    expect(resolveInDir(base, "../escape")).toBeUndefined();
    expect(resolveInDir(base, "/etc/passwd")).toBeUndefined();
  });

  it("runs file operations through shared harness and removes current session", async () => {
    await harness.load(scratch);
    const wrote = await harness.callTool("scratch", {
      op: "write",
      name: "notes/todo.txt",
      content: "hello scratch",
    });
    expect(wrote.isError).toBeUndefined();
    expect(
      (await harness.callTool("scratch", { op: "read", name: "notes/todo.txt" })).content[0]?.text,
    ).toBe("hello scratch");
    const directory = scratchDir(sessionKey(harness.ctx));
    expect(readFileSync(join(directory, "notes", "todo.txt"), "utf8")).toBe("hello scratch");
    expect(
      (await harness.callTool("scratch", { op: "write", name: "../escape", content: "x" })).isError,
    ).toBe(true);
    await harness.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
    expect(existsSync(directory)).toBe(false);
  });

  it("injects one context path and sweeps stale owned directories only", async () => {
    await harness.load(scratch);
    const root = dirname(scratchDir(sessionKey(harness.ctx)));
    const stale = join(root, "old-session");
    const outside = join(dirname(root), "not-scratch");
    mkdirSync(stale, { recursive: true });
    mkdirSync(outside, { recursive: true });
    const old = new Date(Date.now() - 10 * DAY_MS);
    utimesSync(stale, old, old);
    utimesSync(outside, old, old);
    expect(sweepScratch(7)).toContain(basename(stale));
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(outside)).toBe(true);
    const first = await harness.emit("context", { type: "context", messages: [] });
    const result = first.find(
      (value): value is { messages: Array<{ content: unknown }> } =>
        typeof value === "object" && value !== null && "messages" in value,
    );
    expect(result?.messages[0]?.content).toBe(
      scratchContextMessage(scratchDir(sessionKey(harness.ctx))),
    );
  });

  it("keeps a session only on explicit environment opt-in", async () => {
    process.env["SYPI_SCRATCH_KEEP"] = "1";
    expect(keepOnExit()).toBe(true);
    await harness.load(scratch);
    const directory = scratchDir(sessionKey(harness.ctx));
    writeFileSync(join(directory, "keep.txt"), "data");
    await harness.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
    expect(existsSync(directory)).toBe(true);
  });
});
