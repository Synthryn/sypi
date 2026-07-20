/**
 * jardopi-cacheaudit tests — the deterministic detectors, the audit engine, and
 * the extension wiring. No LLM, no real ~/.pi: the harness uses a temp home and
 * the passive path's config is injected.
 */
import { describe, expect, it } from "vitest";
import { createHarness, type RegisteredTool } from "../../test/harness.ts";
import {
  type AuditInput,
  auditPrefix,
  hasHighPrefixVolatility,
  isClean,
  passiveNotice,
  renderReport,
  type ToolLike,
} from "./audit.ts";
import { canonicalizeJson, isCanonicalJson, isCanonicalOrder, scanText } from "./detectors.ts";
import { registerCacheAudit } from "./index.ts";

// --- helpers ---------------------------------------------------------------

function tool(name: string, over: Partial<ToolLike> = {}): ToolLike {
  return { name, description: "", guidelines: [], parameters: undefined, ...over };
}

function input(over: Partial<AuditInput> = {}): AuditInput {
  return { systemPrompt: "", tools: [], prefixMessages: [], ...over };
}

function kinds(text: string): string[] {
  return scanText(text).map((hit) => hit.kind);
}

// --- detectors: volatile text ---------------------------------------------

describe("detectors: volatile text", () => {
  it("flags an interpolated ISO date", () => {
    expect(kinds("Today's date is 2026-07-19.")).toContain("iso-date");
  });

  it("flags a wall-clock time carrying am/pm, a timezone, or seconds", () => {
    expect(kinds("Current: 9:47pm EDT")).toContain("clock-time");
    expect(kinds("at 09:47:00 today")).toContain("clock-time");
  });

  it("does not flag a bare HH:MM (so file:line columns and ratios pass)", () => {
    expect(kinds("see foo.ts:12:30 and ratio 3:45")).not.toContain("clock-time");
  });

  it("flags a unix timestamp but not an ordinary long number run", () => {
    expect(kinds("ts=1721400000")).toContain("unix-timestamp");
    expect(kinds("card 1234567890123456")).not.toContain("unix-timestamp");
  });

  it("flags a UUID", () => {
    expect(kinds("id 550e8400-e29b-41d4-a716-446655440000")).toContain("uuid");
  });

  it("flags a mode/permission flag and a thinking level", () => {
    expect(kinds("mode: bypassPermissions")).toContain("mode");
    expect(kinds("thinking_level = high")).toContain("mode");
  });

  it("flags an email and a home path, both at advisory severity (they can be stable prose)", () => {
    const email = scanText("contact a.user@example.com").find((h) => h.kind === "email");
    expect(email?.severity).toBe("advisory");
    const home = scanText("cwd /Users/alice/proj").find((h) => h.kind === "identity");
    expect(home?.severity).toBe("advisory");
    const username = scanText("the username field").find((h) => h.kind === "identity");
    expect(username?.severity).toBe("advisory");
  });

  it("flags a long hex token at advisory severity", () => {
    const hit = scanText(`token ${"a".repeat(40)}`).find((h) => h.kind === "hex-token");
    expect(hit?.severity).toBe("advisory");
  });

  it("passes clean, stable prose", () => {
    expect(scanText("You are a helpful coding assistant. Use the tools provided.")).toEqual([]);
  });

  it("bounds matches per detector", () => {
    const many = Array.from({ length: 200 }, () => "2020-01-01").join(" ");
    expect(scanText(many).filter((h) => h.kind === "iso-date").length).toBeLessThanOrEqual(25);
  });
});

// --- detectors: structural -------------------------------------------------

describe("detectors: structural", () => {
  it("isCanonicalOrder recognises sorted vs unsorted", () => {
    expect(isCanonicalOrder(["a", "b", "c"])).toBe(true);
    expect(isCanonicalOrder(["b", "a"])).toBe(false);
  });

  it("canonicalizeJson sorts keys deeply, arrays keep order", () => {
    expect(JSON.stringify(canonicalizeJson({ b: 1, a: { d: 2, c: 3 }, list: [3, 1, 2] }))).toBe(
      JSON.stringify({ a: { c: 3, d: 2 }, b: 1, list: [3, 1, 2] }),
    );
  });

  it("isCanonicalJson passes sorted, flags unsorted", () => {
    expect(isCanonicalJson({ a: 1, b: 2 })).toBe(true);
    expect(isCanonicalJson({ b: 1, a: 2 })).toBe(false);
  });
});

// --- audit engine ----------------------------------------------------------

describe("auditPrefix", () => {
  it("flags an interpolated date in the system prompt and recommends the tail", () => {
    const report = auditPrefix(input({ systemPrompt: "You are Pi. Today is 2026-07-19." }));
    expect(isClean(report)).toBe(false);
    const finding = report.findings.find((f) => f.kind === "iso-date");
    expect(finding?.region.kind).toBe("system");
    expect(finding?.severity).toBe("high");
    expect(finding?.recommendation.toLowerCase()).toContain("tail");
  });

  it("flags an interpolated date in a prefix message", () => {
    const report = auditPrefix(
      input({ prefixMessages: [{ role: "user", text: "date 2026-07-19" }] }),
    );
    expect(report.findings.some((f) => f.kind === "iso-date" && f.region.kind === "message")).toBe(
      true,
    );
  });

  it("a stable prefix passes clean", () => {
    const report = auditPrefix(
      input({
        systemPrompt: "You are a careful coding assistant.",
        tools: [tool("apply_patch"), tool("bash"), tool("read")],
        prefixMessages: [{ role: "user", text: "Refactor the parser." }],
      }),
    );
    expect(isClean(report)).toBe(true);
    expect(hasHighPrefixVolatility(report)).toBe(false);
  });

  it("flags a non-canonical tool order as advisory", () => {
    const report = auditPrefix(input({ tools: [tool("read"), tool("bash")] }));
    expect(report.findings.find((f) => f.kind === "tool-order")?.severity).toBe("advisory");
  });

  it("flags a non-canonical tool parameters key order as advisory", () => {
    const report = auditPrefix(
      input({ tools: [tool("x", { parameters: { zeta: 1, alpha: 2 } })] }),
    );
    expect(report.findings.some((f) => f.kind === "json-key-order")).toBe(true);
  });

  it("scans tool description and guidelines for volatile text", () => {
    const report = auditPrefix(
      input({ tools: [tool("t", { description: "snapshot as of 2026-07-19" })] }),
    );
    expect(report.findings.some((f) => f.kind === "iso-date" && f.region.kind === "tool")).toBe(
      true,
    );
  });

  it("sorts findings worst-first", () => {
    const report = auditPrefix(
      input({ systemPrompt: `email a@b.co and date 2026-07-19 and ${"a".repeat(40)}` }),
    );
    const severities = report.findings.map((f) => f.severity);
    expect(severities.indexOf("high")).toBeLessThan(severities.lastIndexOf("advisory"));
  });
});

// --- reporting -------------------------------------------------------------

describe("reporting", () => {
  it("passiveNotice fires only on high-severity prefix content", () => {
    expect(passiveNotice(auditPrefix(input({ systemPrompt: "stable prose" })))).toBeUndefined();
    // advisory-only: a lone unsorted tool order does not raise the passive notice
    expect(
      passiveNotice(auditPrefix(input({ tools: [tool("read"), tool("bash")] }))),
    ).toBeUndefined();
    // advisory-only: a fixed support email in the prefix does not raise the passive notice
    expect(
      passiveNotice(auditPrefix(input({ systemPrompt: "email support@example.com" }))),
    ).toBeUndefined();
    const notice = passiveNotice(auditPrefix(input({ systemPrompt: "date 2026-07-19" })));
    expect(notice).toContain("/cacheaudit");
  });

  it("renderReport reports clean vs findings, ASCII only", () => {
    const clean = renderReport(auditPrefix(input({ systemPrompt: "stable prose" })));
    expect(clean).toContain("Clean");
    const dirty = renderReport(auditPrefix(input({ systemPrompt: "date 2026-07-19" })));
    expect(dirty).toContain("Cache prefix audit");
    expect(dirty).toContain("high");
    expect(dirty).toContain("2026-07-19");
  });
});

// --- extension wiring (harness) -------------------------------------------

function clockTool(): RegisteredTool {
  return {
    name: "clocktool",
    description: "current date 2026-07-19",
    parameters: {},
    execute: () => Promise.resolve({ content: [] }),
  };
}

describe("extension wiring", () => {
  it("/cacheaudit renders a report to the UI", async () => {
    const h = createHarness();
    await h.load((pi) => registerCacheAudit(pi));
    await h.runCommand("cacheaudit");
    expect(h.notifications.at(-1)?.message).toContain("Cache prefix audit");
  });

  it("the command audits the captured prefix, excluding the live tail turn", async () => {
    const h = createHarness();
    await h.load((pi) => registerCacheAudit(pi));
    await h.emit("context", {
      type: "context",
      messages: [
        { role: "user", content: "old turn on 2026-07-19" },
        { role: "user", content: "the live turn" },
      ],
    });
    await h.runCommand("cacheaudit");
    expect(h.notifications.at(-1)?.message).toContain("2026-07-19");
  });

  it("passive scan notifies once when auto is on and a high volatile item sits in the prefix", async () => {
    const h = createHarness();
    h.tools.set("clocktool", clockTool());
    await h.load((pi) => registerCacheAudit(pi, { readConfig: () => ({ auto: true }) }));
    await h.emit("context", { type: "context", messages: [] });
    await h.emit("context", { type: "context", messages: [] });
    const warnings = h.notifications.filter((n) => n.level === "warning");
    expect(warnings.length).toBe(1);
    expect(warnings[0]?.message).toContain("cache-audit");
  });

  it("passive scan stays silent when auto is off", async () => {
    const h = createHarness();
    h.tools.set("clocktool", clockTool());
    await h.load((pi) => registerCacheAudit(pi, { readConfig: () => ({ auto: false }) }));
    await h.emit("context", { type: "context", messages: [] });
    expect(h.notifications.filter((n) => n.level === "warning")).toEqual([]);
  });
});
