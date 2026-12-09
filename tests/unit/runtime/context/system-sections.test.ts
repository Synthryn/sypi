import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  baseSections,
  basePrompt,
  configureBasePrompt,
  environmentLine,
  toolNamesOf,
} from "../../../../packages/runtime/src/context/system-sections.ts";
import { contextSettings } from "../../../../packages/runtime/src/profiles/context-settings.ts";

const base = { child: false, rules: false, liveTools: false } as const;
const tools = (...names: string[]) => new Set(names);

it("mentions commands only when the command tool is offered", () => {
  expect(baseSections({ ...base, tools: tools("read") })).not.toMatch(/command/i);
  expect(baseSections({ ...base, tools: tools("read", "command") })).toMatch(/Commands run/);
});

it("adds the ask, todo and job lines only for the tools that exist", () => {
  const without = baseSections({ ...base, tools: tools("read", "command") });
  expect(without).not.toMatch(/Ask the person|todo list|background/);
  const withAll = baseSections({ ...base, tools: tools("ask", "todo", "wait") });
  expect(withAll).toMatch(/Ask the person/);
  expect(withAll).toMatch(/todo list/);
  expect(withAll).toMatch(/background/);
});

it("offers the settings line only with the settings kind", () => {
  expect(baseSections({ ...base, tools: tools("read") })).not.toMatch(/settings/i);
  expect(baseSections({ ...base, tools: tools("read"), kinds: ["settings"] })).toMatch(/declined/);
});

it("gives child runs the short variant with no ask or settings", () => {
  const all = { tools: tools("ask", "command", "todo"), kinds: ["settings"], liveTools: true };
  const child = baseSections({ ...base, ...all, child: true });
  const parent = baseSections({ ...base, ...all });
  expect(child).toMatch(/subagent/);
  expect(child).not.toMatch(/Ask the person|settings|tools on offer/);
  expect(parent).not.toMatch(/subagent/);
  expect(Buffer.byteLength(child)).toBeLessThan(Buffer.byteLength(parent));
});

it("keeps the base under the byte budget even with everything on", () => {
  const text = baseSections({
    tools: tools("read", "command", "todo", "wait", "ask"),
    kinds: ["settings"],
    child: false,
    rules: true,
    liveTools: true,
  });
  expect(Buffer.byteLength(text)).toBeLessThan(2400);
});

it("collects tool names from every provider dialect", () => {
  expect(
    [
      ...toolNamesOf([
        { name: "a" },
        { type: "function", function: { name: "b" } },
        { toolSpec: { name: "c" } },
        { functionDeclarations: [{ name: "d" }] },
      ]),
    ].toSorted(),
  ).toEqual(["a", "b", "c", "d"]);
});

it("names the cwd, platform and branch in the environment line", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-env-"));
  try {
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/feature/x\n");
    const line = await environmentLine(root, new Date(2026, 11, 8, 12));
    expect(line).toContain(`cwd ${root}`);
    expect(line).toContain("2026-12-08");
    expect(line).toContain(process.platform);
    expect(line).toContain("git feature/x");
    expect(await environmentLine(join(root, "none"))).not.toContain("git ");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("lets the profile turn the environment line off and rejects other values", () => {
  expect(contextSettings({}).environmentLine).toBe("on");
  expect(contextSettings({ environmentLine: "off" }).environmentLine).toBe("off");
  expect(() => contextSettings({ environmentLine: "maybe" })).toThrow("invalid Context settings");
});

it("replaces, drops or keeps the base prompt by setting, warning when the file is unusable", () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-base-"));
  const input = { ...base, tools: tools("read") };
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(message);
  try {
    writeFileSync(join(root, "base.md"), "  Custom base.\n");
    writeFileSync(join(root, "empty.md"), "\n");
    configureBasePrompt("base.md", root, warn);
    expect(basePrompt(input)).toBe("Custom base.");
    configureBasePrompt("off", root, warn);
    expect(basePrompt(input)).toBe("");
    expect(warnings).toEqual([]);
    for (const missing of ["none.md", "empty.md"]) {
      configureBasePrompt(missing, root, warn);
      expect(basePrompt(input)).toBe(baseSections(input));
    }
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("none.md");
    configureBasePrompt("builtin", root, warn);
    expect(basePrompt(input)).toBe(baseSections(input));
  } finally {
    configureBasePrompt("builtin", root, warn);
    rmSync(root, { recursive: true, force: true });
  }
});
