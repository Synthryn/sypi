import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { profilePath } from "../../core/profile.ts";
import { scratchDir, scratchRoot, sweepScratch } from "../../core/paths.ts";
import { createHarness } from "../../test/harness.ts";
import sypiScratch, {
  keepOnExit,
  resolveInDir,
  scratchContextMessage,
  sessionKey,
  ttlDays,
} from "./index.ts";

const DAY_MS = 86_400_000;

interface ContextResult {
  messages: Array<{ role: string; content: unknown }>;
}

function firstContextResult(results: unknown[]): ContextResult | undefined {
  const hit = results.find(
    (result): result is ContextResult =>
      typeof result === "object" && result !== null && "messages" in result,
  );
  return hit;
}

describe("sypi-scratch", () => {
  afterEach(() => {
    delete process.env["SYPI_SCRATCH_TTL_DAYS"];
    delete process.env["SYPI_SCRATCH_KEEP"];
  });

  describe("config", () => {
    it("resolves TTL days by precedence: env → profile → default 7", () => {
      const h = createHarness(); // isolates PI_CODING_AGENT_DIR to a temp home

      // No env, no profile → default.
      expect(ttlDays(h.home)).toBe(7);

      // A profile's scratch.ttlDays is honored.
      writeFileSync(profilePath("personal"), JSON.stringify({ scratch: { ttlDays: 3 } }));
      expect(ttlDays(h.home)).toBe(3);

      // A project override reaches scratch only after the host trusts it.
      const override = join(h.cwd, ".sypi", "profile.json");
      mkdirSync(dirname(override), { recursive: true });
      writeFileSync(override, JSON.stringify({ scratch: { ttlDays: 2 } }));
      expect(ttlDays(h.cwd)).toBe(3);
      expect(ttlDays(h.cwd, true)).toBe(2);

      // Env overrides the profile as a one-off.
      process.env["SYPI_SCRATCH_TTL_DAYS"] = "5";
      expect(ttlDays(h.home)).toBe(5);

      // Bad env values are ignored (fall back to the profile).
      process.env["SYPI_SCRATCH_TTL_DAYS"] = "-1";
      expect(ttlDays(h.home)).toBe(3);
      process.env["SYPI_SCRATCH_TTL_DAYS"] = "nonsense";
      expect(ttlDays(h.home)).toBe(3);
    });

    it("keep-on-exit is off unless explicitly enabled", () => {
      expect(keepOnExit()).toBe(false);
      process.env["SYPI_SCRATCH_KEEP"] = "true";
      expect(keepOnExit()).toBe(true);
      process.env["SYPI_SCRATCH_KEEP"] = "1";
      expect(keepOnExit()).toBe(true);
      process.env["SYPI_SCRATCH_KEEP"] = "0";
      expect(keepOnExit()).toBe(false);
    });
  });

  describe("resolveInDir (escape rejection)", () => {
    const base = "/tmp/scratch-base";
    it("accepts names inside the dir, including subpaths", () => {
      expect(resolveInDir(base, "a.txt")).toBe(join(base, "a.txt"));
      expect(resolveInDir(base, "sub/a.txt")).toBe(join(base, "sub", "a.txt"));
      expect(resolveInDir(base, "sub/../a.txt")).toBe(join(base, "a.txt"));
    });
    it("rejects parent escapes, absolute paths, and the dir itself", () => {
      expect(resolveInDir(base, "..")).toBeUndefined();
      expect(resolveInDir(base, "../escape")).toBeUndefined();
      expect(resolveInDir(base, "sub/../../escape")).toBeUndefined();
      expect(resolveInDir(base, "/etc/passwd")).toBeUndefined();
      expect(resolveInDir(base, "")).toBeUndefined();
    });
  });

  describe("scratch tool", () => {
    it("op:path returns/creates the session dir under scratchRoot (outside any repo)", async () => {
      const h = createHarness();
      await h.load(sypiScratch);

      const result = await h.callTool("scratch", { op: "path" });
      const dir = result.content[0]?.text ?? "";

      expect(existsSync(dir)).toBe(true);
      expect(dir.startsWith(scratchRoot())).toBe(true);
      expect(result.isError).toBeUndefined();
    });

    it("round-trips write → read, supporting subdirs", async () => {
      const h = createHarness();
      await h.load(sypiScratch);

      const wrote = await h.callTool("scratch", {
        op: "write",
        name: "notes/todo.txt",
        content: "hello scratch",
      });
      expect(wrote.isError).toBeUndefined();

      const read = await h.callTool("scratch", { op: "read", name: "notes/todo.txt" });
      expect(read.content[0]?.text).toBe("hello scratch");

      const dir = (await h.callTool("scratch", { op: "path" })).content[0]?.text ?? "";
      expect(readFileSync(join(dir, "notes", "todo.txt"), "utf8")).toBe("hello scratch");
    });

    it("op:list shows entries and op:clear wipes them", async () => {
      const h = createHarness();
      await h.load(sypiScratch);

      await h.callTool("scratch", { op: "write", name: "a.txt", content: "1" });
      await h.callTool("scratch", { op: "write", name: "b.txt", content: "2" });

      const listed = (await h.callTool("scratch", { op: "list" })).content[0]?.text ?? "";
      expect(listed).toContain("a.txt");
      expect(listed).toContain("b.txt");

      await h.callTool("scratch", { op: "clear" });
      const dir = (await h.callTool("scratch", { op: "path" })).content[0]?.text ?? "";
      expect(existsSync(dir)).toBe(true);
      expect(existsSync(join(dir, "a.txt"))).toBe(false);
      expect((await h.callTool("scratch", { op: "list" })).content[0]?.text).toBe("(empty)");
    });

    it("rejects reads/writes that escape the session dir", async () => {
      const h = createHarness();
      await h.load(sypiScratch);

      const badWrite = await h.callTool("scratch", {
        op: "write",
        name: "../pwned.txt",
        content: "x",
      });
      expect(badWrite.isError).toBe(true);

      const badRead = await h.callTool("scratch", { op: "read", name: "/etc/passwd" });
      expect(badRead.isError).toBe(true);

      const dir = (await h.callTool("scratch", { op: "path" })).content[0]?.text ?? "";
      expect(existsSync(join(dirname(dir), "pwned.txt"))).toBe(false);
    });

    it("write requires name and content; read reports missing files", async () => {
      const h = createHarness();
      await h.load(sypiScratch);

      expect((await h.callTool("scratch", { op: "write", content: "x" })).isError).toBe(true);
      expect((await h.callTool("scratch", { op: "write", name: "a.txt" })).isError).toBe(true);
      expect((await h.callTool("scratch", { op: "read", name: "missing.txt" })).isError).toBe(true);
    });
  });

  describe("context hook", () => {
    it("injects the scratch path once, then dedups", async () => {
      const h = createHarness();
      await h.load(sypiScratch);

      const dir = scratchDir(sessionKey(h.ctx));
      const first = firstContextResult(await h.emit("context", { type: "context", messages: [] }));
      expect(first).toBeDefined();
      const injected = first?.messages[0]?.content;
      expect(typeof injected === "string" && injected.includes(dir)).toBe(true);

      // Re-emit with the injected block already present → no second injection.
      const second = firstContextResult(
        await h.emit("context", {
          type: "context",
          messages: [{ role: "user", content: scratchContextMessage(dir) }],
        }),
      );
      expect(second).toBeUndefined();
    });
  });

  describe("lifecycle", () => {
    it("session_shutdown wipes this session's dir by default", async () => {
      const h = createHarness();
      await h.load(sypiScratch);

      const dir = scratchDir(sessionKey(h.ctx));
      writeFileSync(join(dir, "keep.txt"), "data");
      expect(existsSync(dir)).toBe(true);

      await h.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
      expect(existsSync(dir)).toBe(false);
    });

    it("session_shutdown keeps the dir when SYPI_SCRATCH_KEEP=1", async () => {
      process.env["SYPI_SCRATCH_KEEP"] = "1";
      const h = createHarness();
      await h.load(sypiScratch);

      const dir = scratchDir(sessionKey(h.ctx));
      writeFileSync(join(dir, "keep.txt"), "data");

      await h.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
      expect(existsSync(dir)).toBe(true);
    });

    it("session_start sweeps dirs older than the TTL, keeping fresh + current", async () => {
      const h = createHarness();
      await h.load(sypiScratch);
      const root = scratchRoot();

      const stale = join(root, "old-session");
      const fresh = join(root, "new-session");
      mkdirSync(stale, { recursive: true });
      mkdirSync(fresh, { recursive: true });
      const old = new Date(Date.now() - 10 * DAY_MS);
      utimesSync(stale, old, old);

      // Current session dir must be created and protected even if stale.
      const currentDir = scratchDir(sessionKey(h.ctx));
      utimesSync(currentDir, old, old);

      await h.emit("session_start", { type: "session_start", reason: "startup" });

      expect(existsSync(stale)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(existsSync(currentDir)).toBe(true);
    });

    it("sweepScratch is crash-safe and returns removed names", () => {
      createHarness(); // sets PI_CODING_AGENT_DIR to an isolated temp home
      const root = scratchRoot();
      const stale = join(root, "crashed");
      mkdirSync(stale, { recursive: true });
      const old = new Date(Date.now() - 30 * DAY_MS);
      utimesSync(stale, old, old);

      const removed = sweepScratch(7);
      expect(removed).toContain(basename(stale));
      expect(existsSync(stale)).toBe(false);
    });

    it("sweepScratch stays inside scratchRoot — never removes anything outside", () => {
      createHarness(); // sets PI_CODING_AGENT_DIR to an isolated temp home
      const root = scratchRoot();
      const old = new Date(Date.now() - 30 * DAY_MS);

      // A stale dir OUTSIDE the scratch root (sibling) must survive the sweep.
      const outside = join(dirname(root), "not-scratch");
      mkdirSync(outside, { recursive: true });
      utimesSync(outside, old, old);

      // A stale dir INSIDE the root is fair game.
      const inside = join(root, "old");
      mkdirSync(inside, { recursive: true });
      utimesSync(inside, old, old);

      const removed = sweepScratch(7);
      expect(removed).toContain("old");
      expect(existsSync(inside)).toBe(false);
      expect(existsSync(outside)).toBe(true);
    });
  });
});
