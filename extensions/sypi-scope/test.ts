import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import { writeProfile } from "../../core/profile.ts";
import { extractPathTokens, inScope } from "./allowed.ts";
import {
  blastFingerprint,
  classifySensitive,
  computeBlast,
  estimateLines,
  overBudget,
  renderBlast,
  touchedPaths,
} from "./blast.ts";
import { type ScopeConfig, DEFAULT_CONFIG, readScopeConfig } from "./config.ts";
import { registerScope, type ScopeDeps } from "./index.ts";
import { isNight, RateLimiter } from "./nag.ts";

// --- helpers ---------------------------------------------------------------

const NOW = 1_000_000;

/** A config with the night window disabled, so timezone never flakes a test. */
function cfg(overrides: Partial<ScopeConfig> = {}): ScopeConfig {
  return { ...DEFAULT_CONFIG, night: false, ...overrides };
}

/** Load the guard with injected deps: fixed clock, default config, empty scope. */
async function load(deps: ScopeDeps = {}, options?: { cwd?: string }): Promise<Harness> {
  const h = options?.cwd !== undefined ? createHarness({ cwd: options.cwd }) : createHarness();
  const base: ScopeDeps = {
    now: () => NOW,
    readConfig: () => cfg(),
    allowedPaths: () => ({ root: h.cwd, allowed: new Set<string>() }),
  };
  await h.load((pi) => {
    registerScope(pi, { ...base, ...deps });
  });
  return h;
}

type Block = { block: true; reason: string } | undefined;

function read(h: Harness, path: string): Promise<Block> {
  return h.emitToolCall({
    toolName: "read",
    toolCallId: `read-${path}`,
    input: { path },
  }) as Promise<Block>;
}

function edit(h: Harness, path: string, text = "x"): Promise<Block> {
  return h.emitToolCall({
    toolName: "edit",
    toolCallId: `edit-${path}`,
    input: { path, op: "replace", text },
  }) as Promise<Block>;
}

function write(h: Harness, path: string, content: string): Promise<Block> {
  return h.emitToolCall({
    toolName: "write",
    toolCallId: `write-${path}`,
    input: { path, content },
  }) as Promise<Block>;
}

function applyPatch(h: Harness, patch: string): Promise<Block> {
  return h.emitToolCall({
    toolName: "apply_patch",
    toolCallId: "apply",
    input: { patch },
  }) as Promise<Block>;
}

/** An apply_patch envelope that ADDS each file (new files → read-before-edit exempt). */
function addPatch(files: Array<{ path: string; lines: number }>): string {
  const parts = ["*** Begin Patch"];
  for (const f of files) {
    parts.push(`*** Add File: ${f.path}`);
    for (let i = 0; i < f.lines; i += 1) parts.push(`+line ${i}`);
  }
  parts.push("*** End Patch");
  return parts.join("\n");
}

describe("scope profile resolution", () => {
  it("uses a project scope override only after project trust", async () => {
    const h = await load({ readConfig: readScopeConfig });
    writeProfile({ name: "personal", scope: { maxFiles: 9 } });
    const projectState = join(h.cwd, ".sypi");
    mkdirSync(projectState);
    writeFileSync(join(projectState, "profile.json"), '{"scope":{"maxFiles":2}}\n');

    h.projectTrusted = false;
    const untrusted = await applyPatch(
      h,
      addPatch([
        { path: "one.ts", lines: 1 },
        { path: "two.ts", lines: 1 },
        { path: "three.ts", lines: 1 },
        { path: "four.ts", lines: 1 },
        { path: "five.ts", lines: 1 },
      ]),
    );
    expect(untrusted).toBeUndefined();

    h.projectTrusted = true;
    const trusted = await applyPatch(
      h,
      addPatch([
        { path: "two.ts", lines: 1 },
        { path: "six.ts", lines: 1 },
        { path: "seven.ts", lines: 1 },
      ]),
    );
    expect(trusted?.block).toBe(true);
    expect(trusted?.reason).toContain("3 files");
  });
});

// --- read-before-edit ------------------------------------------------------

describe("read-before-edit", () => {
  it("blocks an edit to an existing file not read this session", async () => {
    const h = await load();
    writeFileSync(join(h.cwd, "a.ts"), "existing\n");
    const result = await edit(h, "a.ts");
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("read-before-edit");
    expect(result?.reason).toContain("a.ts");
  });

  it("allows the edit once the file has been read", async () => {
    const h = await load();
    writeFileSync(join(h.cwd, "a.ts"), "existing\n");
    await read(h, "a.ts");
    expect(await edit(h, "a.ts")).toBeUndefined();
  });

  it("exempts a write that creates a new file (nothing to read first)", async () => {
    const h = await load();
    expect(await write(h, "brand-new.ts", "hello\n")).toBeUndefined();
  });

  it("remembers a file it just wrote, so a later edit is not re-blocked", async () => {
    const h = await load();
    // Create via write (new → exempt, marked known), then simulate the tool
    // landing it on disk; the follow-up edit sees an existing+known file.
    await write(h, "b.ts", "content\n");
    writeFileSync(join(h.cwd, "b.ts"), "content\n");
    expect(await edit(h, "b.ts")).toBeUndefined();
  });

  it("blocks a multi-file patch that updates an existing unread file", async () => {
    const h = await load();
    writeFileSync(join(h.cwd, "existing.ts"), "old\n");
    const patch = [
      "*** Begin Patch",
      "*** Update File: existing.ts",
      "@@",
      "-old",
      "+new",
      "*** End Patch",
    ].join("\n");
    const result = await applyPatch(h, patch);
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("existing.ts");
  });
});

// --- blast-radius preview + diff-size budget -------------------------------

describe("blast-radius gate", () => {
  it("gates an oversized multi-file batch with a summary, then allows the repeat", async () => {
    const h = await load({ readConfig: () => cfg({ maxFiles: 4 }) });
    const patch = addPatch([
      { path: "src/one.ts", lines: 1 },
      { path: "src/two.ts", lines: 1 },
      { path: "src/three.ts", lines: 1 },
      { path: "src/four.ts", lines: 1 },
      { path: "src/five.ts", lines: 1 },
      { path: "src/auth/login.ts", lines: 1 },
    ]);
    const first = await applyPatch(h, patch);
    expect(first?.block).toBe(true);
    expect(first?.reason).toContain("scope gate");
    expect(first?.reason).toContain("6 files");
    expect(first?.reason).toContain("touches auth"); // sensitive area surfaced
    // A deliberate repeat of the exact same batch is acknowledged and proceeds.
    expect(await applyPatch(h, patch)).toBeUndefined();
    expect(h.sentMessages).toContainEqual(
      expect.objectContaining({
        customType: "sypi.scope.gate",
        content: expect.stringContaining("advisory override after one identical rejection"),
        display: true,
      }),
    );
  });

  it("re-blocks a changed batch instead of treating its file set as a repeat", async () => {
    const h = await load({ readConfig: () => cfg({ maxLines: 1 }) });
    const first = Array.from({ length: 2 }, (_, i) => `first ${i}`).join("\n");
    const changed = Array.from({ length: 2 }, (_, i) => `changed ${i}`).join("\n");
    expect((await write(h, "config/settings.ts", first))?.block).toBe(true);
    expect((await write(h, "config/settings.ts", changed))?.block).toBe(true);
    expect(h.sentMessages).toHaveLength(0);
  });

  it("fails closed until the advisory override is recorded", async () => {
    let record = false;
    const h = await load({
      readConfig: () => cfg({ maxLines: 1 }),
      reportAdvisory: () => {
        if (!record) throw new Error("transcript unavailable");
      },
    });
    const big = Array.from({ length: 2 }, (_, i) => `line ${i}`).join("\n");
    expect((await write(h, "config/settings.ts", big))?.block).toBe(true);
    const unavailable = await write(h, "config/settings.ts", big);
    expect(unavailable?.block).toBe(true);
    expect(unavailable?.reason).toBe(
      "scope gate: advisory override was not recorded. Retry this exact change after the transcript is available.",
    );
    record = true;
    expect(await write(h, "config/settings.ts", big)).toBeUndefined();
  });

  it("gates a single large diff on the line budget", async () => {
    const h = await load({ readConfig: () => cfg({ maxLines: 150 }) });
    const big = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    const result = await write(h, "config/settings.ts", big);
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("~200 lines");
    expect(result?.reason).toContain("touches config");
  });

  it("does not gate a small in-scope edit", async () => {
    const h = await load();
    writeFileSync(join(h.cwd, "small.ts"), "a\n");
    await read(h, "small.ts");
    expect(await edit(h, "small.ts", "b")).toBeUndefined();
  });

  // --- recovery carve-out ---

  it("allows a whole-file write as recovery once the same file was edited incrementally this session", async () => {
    const h = await load({ readConfig: () => cfg({ maxLines: 5 }) });
    writeFileSync(join(h.cwd, "broken.ts"), "old\n");
    await read(h, "broken.ts");
    // an incremental edit dirties the file (small enough to not itself gate).
    expect(await edit(h, "broken.ts", "x")).toBeUndefined();
    const big = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    // a large whole-file write to the SAME file passes as recovery, no repeat.
    expect(await write(h, "broken.ts", big)).toBeUndefined();
  });

  it("still blocks a large whole-file write to a clean, untouched file", async () => {
    const h = await load({ readConfig: () => cfg({ maxLines: 5 }) });
    const big = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const result = await write(h, "clean.ts", big);
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("scope gate");
  });

  it("names the recovery carve-out in the block message", async () => {
    const h = await load({ readConfig: () => cfg({ maxLines: 5 }) });
    const big = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const result = await write(h, "clean.ts", big);
    expect(result?.reason?.toLowerCase()).toContain("recovery");
    expect(result?.reason?.toLowerCase()).toContain("whole-file write");
  });

  it("does not treat a fresh write to an unrelated file as recovery", async () => {
    const h = await load({ readConfig: () => cfg({ maxLines: 5 }) });
    writeFileSync(join(h.cwd, "broken.ts"), "old\n");
    await read(h, "broken.ts");
    expect(await edit(h, "broken.ts", "x")).toBeUndefined(); // dirties broken.ts only
    const big = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const result = await write(h, "other.ts", big);
    expect(result?.block).toBe(true);
  });

  // --- fully-read message ordering ---

  it("leads with repeat-to-proceed when the target was fully read this session", async () => {
    const h = await load({ readConfig: () => cfg({ maxLines: 5 }) });
    writeFileSync(join(h.cwd, "clean.ts"), "old\n");
    await read(h, "clean.ts"); // full read, no offset/limit
    const big = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const result = await write(h, "clean.ts", big);
    expect(result?.block).toBe(true);
    const reason = result?.reason ?? "";
    const repeatIdx = reason.indexOf("re-send the identical write to proceed");
    const smallerIdx = reason.indexOf("break it into smaller");
    expect(repeatIdx).toBeGreaterThan(-1);
    expect(smallerIdx).toBeGreaterThan(-1);
    expect(repeatIdx).toBeLessThan(smallerIdx);
  });

  it("keeps the current message order for an unread target", async () => {
    const h = await load({ readConfig: () => cfg({ maxLines: 5 }) });
    const big = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const result = await write(h, "clean.ts", big); // never read, brand-new
    expect(result?.block).toBe(true);
    const reason = result?.reason ?? "";
    const repeatIdx = reason.indexOf("repeat this exact change to proceed deliberately");
    const smallerIdx = reason.indexOf("Break it into smaller");
    expect(repeatIdx).toBeGreaterThan(-1);
    expect(smallerIdx).toBeGreaterThan(-1);
    expect(smallerIdx).toBeLessThan(repeatIdx);
  });

  it("keeps the current message order for a partially (ranged) read target", async () => {
    const h = await load({ readConfig: () => cfg({ maxLines: 5 }) });
    writeFileSync(join(h.cwd, "partial.ts"), "old\n");
    await h.emitToolCall({
      toolName: "read",
      toolCallId: "read-partial.ts",
      input: { path: "partial.ts", offset: 1, limit: 1 },
    });
    const big = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const result = await write(h, "partial.ts", big);
    expect(result?.block).toBe(true);
    const reason = result?.reason ?? "";
    const repeatIdx = reason.indexOf("repeat this exact change to proceed deliberately");
    const smallerIdx = reason.indexOf("Break it into smaller");
    expect(repeatIdx).toBeGreaterThan(-1);
    expect(smallerIdx).toBeGreaterThan(-1);
    expect(smallerIdx).toBeLessThan(repeatIdx);
  });

  it("still applies the dirty-recovery carve-out when the file was fully read first", async () => {
    const h = await load({ readConfig: () => cfg({ maxLines: 5 }) });
    writeFileSync(join(h.cwd, "broken.ts"), "old\n");
    await read(h, "broken.ts");
    expect(await edit(h, "broken.ts", "x")).toBeUndefined(); // dirties broken.ts
    const big = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    // recovery carve-out still applies: no block at all, not even the
    // fully-read-reordered one.
    expect(await write(h, "broken.ts", big)).toBeUndefined();
  });
});

// --- scope flag ------------------------------------------------------------

/** Injected declared-scope: only files under extensions/sypi-scope/ are in scope. */
function declared(): { root: string; allowed: Set<string> } {
  return { root: "/repo", allowed: new Set(["extensions/sypi-scope/**"]) };
}

describe("scope flag", () => {
  it("flags an edit that lands outside the declared task paths", async () => {
    const h = await load({ allowedPaths: declared }, { cwd: "/repo" });
    await write(h, "src/other.ts", "new\n");
    expect(h.sentMessages).toHaveLength(1);
    const message = h.sentMessages[0];
    expect(message?.customType).toBe("sypi.scope.flag");
    expect(String(message?.content)).toContain("src/other.ts");
    expect(String(message?.content)).toContain("outside the declared task scope");
  });

  it("stays silent for an edit inside the declared paths", async () => {
    const h = await load({ allowedPaths: declared }, { cwd: "/repo" });
    await write(h, "extensions/sypi-scope/new.ts", "ok\n");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("stays silent when nothing is declared", async () => {
    const h = await load(
      { allowedPaths: () => ({ root: "/repo", allowed: new Set() }) },
      { cwd: "/repo" },
    );
    await write(h, "anywhere/whatever.ts", "x\n");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("rate-limits repeated flags for the same out-of-scope file", async () => {
    const h = await load({ allowedPaths: declared }, { cwd: "/repo" });
    await write(h, "src/other.ts", "one\n");
    await write(h, "src/other.ts", "two\n"); // same file, same window → suppressed
    expect(h.sentMessages).toHaveLength(1);
  });

  it("honors the night don't-nag window", async () => {
    // start:0,end:24 is night at every local hour, so the flag is suppressed
    // regardless of the machine timezone.
    const h = await load(
      { allowedPaths: declared, readConfig: () => cfg({ night: { start: 0, end: 24 } }) },
      { cwd: "/repo" },
    );
    await write(h, "src/other.ts", "x\n");
    expect(h.sentMessages).toHaveLength(0);
  });
});

// --- unit: blast -----------------------------------------------------------

describe("touchedPaths / estimateLines", () => {
  it("reads edit + write single paths", () => {
    expect(touchedPaths("edit", { path: "a.ts" })).toEqual(["a.ts"]);
    expect(touchedPaths("write", { path: "b.ts" })).toEqual(["b.ts"]);
    expect(estimateLines("edit", { text: "l1\nl2\nl3" })).toBe(3);
    expect(estimateLines("write", { content: "x\ny" })).toBe(2);
  });
  it("reads ast_edit apply paths and apply_patch envelopes", () => {
    expect(touchedPaths("ast_edit", { op: "apply", paths: ["x.ts", "y.ts"] })).toEqual([
      "x.ts",
      "y.ts",
    ]);
    expect(touchedPaths("ast_edit", { op: "preview", paths: ["x.ts"] })).toEqual([]);
    const patch = addPatch([
      { path: "a.ts", lines: 2 },
      { path: "b.ts", lines: 3 },
    ]);
    expect(touchedPaths("apply_patch", { patch })).toEqual(["a.ts", "b.ts"]);
    expect(estimateLines("apply_patch", { patch })).toBe(5);
  });
  it("returns nothing for non-mutating tools", () => {
    expect(touchedPaths("bash", { command: "ls" })).toEqual([]);
    expect(touchedPaths("read", { path: "a.ts" })).toEqual([]);
  });
});

describe("classifySensitive", () => {
  it("labels auth / db / config / secrets paths", () => {
    expect(classifySensitive("src/auth/login.ts")).toContain("auth");
    expect(classifySensitive("db/migrations/001.sql")).toContain("db");
    expect(classifySensitive("tsconfig.json")).toContain("config");
    expect(classifySensitive("deploy/id_rsa")).toContain("secrets");
    expect(classifySensitive("src/util/format.ts")).toEqual([]);
  });
});

describe("overBudget / fingerprint / renderBlast", () => {
  it("gates on the file-count or line budget", () => {
    const many = computeBlast(
      "apply_patch",
      {
        patch: addPatch([
          { path: "a.ts", lines: 1 },
          { path: "b.ts", lines: 1 },
        ]),
      },
      "/repo",
      "/repo",
    );
    expect(overBudget(many, 1, 999)).toBe(true); // 2 files > 1
    expect(overBudget(many, 9, 999)).toBe(false);
    const wide = computeBlast("write", { path: "a.ts", content: "x\ny\nz" }, "/repo", "/repo");
    expect(overBudget(wide, 9, 2)).toBe(true); // 3 lines > 2
  });
  it("fingerprints by the file set (stable across line wobble)", () => {
    const a = computeBlast(
      "apply_patch",
      { patch: addPatch([{ path: "a.ts", lines: 1 }]) },
      "/r",
      "/r",
    );
    const b = computeBlast(
      "apply_patch",
      { patch: addPatch([{ path: "a.ts", lines: 9 }]) },
      "/r",
      "/r",
    );
    expect(blastFingerprint(a)).toBe(blastFingerprint(b));
  });
  it("renders a one-line preview", () => {
    const blast = computeBlast(
      "write",
      { path: "src/auth/x.ts", content: "a\nb" },
      "/repo",
      "/repo",
    );
    expect(renderBlast(blast)).toBe("1 file, ~2 lines, touches auth");
  });
});

// --- unit: allowed ---------------------------------------------------------

describe("extractPathTokens", () => {
  it("lifts path-shaped tokens incl. globs, ignoring bare words", () => {
    const tokens = extractPathTokens(
      "Work in `extensions/sypi-scope/**` and core/gate.ts. Do NOT touch package.",
    );
    expect(tokens).toContain("extensions/sypi-scope/**");
    expect(tokens).toContain("core/gate.ts");
    expect(tokens).not.toContain("package");
  });
});

describe("inScope", () => {
  it("matches globs, dir prefixes, and exact files", () => {
    const allowed = new Set(["extensions/sypi-scope/**", "core/gate.ts", "docs/"]);
    expect(inScope("extensions/sypi-scope/index.ts", allowed)).toBe(true);
    expect(inScope("core/gate.ts", allowed)).toBe(true);
    expect(inScope("docs/plan.md", allowed)).toBe(true);
    expect(inScope("extensions/sypi-goal/index.ts", allowed)).toBe(false);
    expect(inScope("core/state.ts", allowed)).toBe(false);
  });
  it("treats an empty declared set as no restriction", () => {
    expect(inScope("anything.ts", new Set())).toBe(true);
  });
});

// --- unit: nag -------------------------------------------------------------

describe("isNight", () => {
  it("handles a window that wraps midnight", () => {
    const w = { start: 22, end: 7 };
    expect(isNight(new Date(2026, 6, 19, 23, 0), w)).toBe(true);
    expect(isNight(new Date(2026, 6, 19, 3, 0), w)).toBe(true);
    expect(isNight(new Date(2026, 6, 19, 12, 0), w)).toBe(false);
  });
  it("is never night when disabled", () => {
    expect(isNight(new Date(2026, 6, 19, 3, 0), false)).toBe(false);
  });
});

describe("RateLimiter", () => {
  it("allows a key once per window", () => {
    const rl = new RateLimiter(1000);
    expect(rl.allow("k", 0)).toBe(true);
    expect(rl.allow("k", 500)).toBe(false);
    expect(rl.allow("k", 1500)).toBe(true);
    expect(rl.allow("other", 500)).toBe(true);
  });
});
