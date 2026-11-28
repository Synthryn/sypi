import { expect, it } from "vitest";
import { PLUGIN_HOST_MAX_DEADLINE_MS } from "../../../protocol/src/plugin-host-contract.ts";
import {
  consentWaitMs,
  DEFAULT_TOOL_DEADLINES,
  parseToolDeadlinePolicy,
  toolCallMs,
  type ToolDeadlinePolicy,
} from "./tool-deadlines.ts";

it("defaults give a tool a minute, a call that waits for the user ten, and a long ssh command its time", () => {
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "other", "other.tool")).toBe(60_000);
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "forgejo", "forgejo.pr.view")).toBe(60_000);
  for (const write of ["forgejo.pr.comment", "forgejo.issue.comment", "forgejo.pr.create"])
    expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "forgejo", write)).toBe(600_000);
  // ssh.exec accepts commands of up to 600 s, plus the margin the plugin keeps to answer.
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "ssh-hosts", "ssh.exec")).toBeGreaterThanOrEqual(
    602_000,
  );
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "ssh-hosts", "ssh.ls")).toBe(60_000);
  // Parallel children may each run for minutes; applying their work is quick.
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "subagents", "delegate-tool")).toBeGreaterThan(300_000);
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "subagents", "delegate-apply")).toBe(60_000);
  // An image call may use the whole 120 s network window plus the plugin's decode margin.
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "image-gen", "image.generate")).toBeGreaterThan(
    120_000,
  );
  // A test suite may run for the longest timeout the package allows (900 s) plus the margin to answer.
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "test-runner", "tests.run")).toBeGreaterThan(900_000);
  // A model pull may download for the plugin's longest pull limit (900 s by default); the other tools stay quick.
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "local-models", "localmodels.pull")).toBeGreaterThan(
    900_000,
  );
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "local-models", "localmodels.list")).toBe(60_000);
  // A research runs rounds of parallel children, for as long as its own time budget allows.
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "research", "research.report")).toBeGreaterThan(
    900_000,
  );
  // A capture that waits for the person to choose a region gets the user-wait window.
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "screenshot", "screenshot.capture")).toBe(600_000);
  expect(consentWaitMs(DEFAULT_TOOL_DEADLINES)).toBe(600_000);
});

it("a tool's own budget beats its package's, which beats the default; the maximum beats all", () => {
  const custom: ToolDeadlinePolicy = {
    ...DEFAULT_TOOL_DEADLINES,
    maxMs: 300_000,
    packages: {
      pkg: { toolMs: 90_000, tools: { slow: 200_000, huge: 900_000 }, waitsForUser: ["ask"] },
    },
  };
  expect(toolCallMs(custom, "pkg", "plain")).toBe(90_000);
  expect(toolCallMs(custom, "pkg", "slow")).toBe(200_000);
  expect(toolCallMs(custom, "pkg", "ask")).toBe(300_000);
  expect(toolCallMs(custom, "pkg", "huge")).toBe(300_000);
  expect(toolCallMs(custom, "elsewhere", "slow")).toBe(60_000);
  expect(consentWaitMs(custom)).toBe(300_000);
});

it("package and tool names never reach object prototype members", () => {
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "__proto__", "constructor")).toBe(60_000);
  expect(toolCallMs(DEFAULT_TOOL_DEADLINES, "ssh-hosts", "toString")).toBe(60_000);
});

it("accepts the defaults and refuses budgets outside the bounds or of the wrong shape", () => {
  expect(parseToolDeadlinePolicy(JSON.parse(JSON.stringify(DEFAULT_TOOL_DEADLINES)))).toEqual(
    DEFAULT_TOOL_DEADLINES,
  );
  const refused: unknown[] = [
    null,
    { ...DEFAULT_TOOL_DEADLINES, toolMs: 500 },
    { ...DEFAULT_TOOL_DEADLINES, maxMs: PLUGIN_HOST_MAX_DEADLINE_MS + 1 },
    { ...DEFAULT_TOOL_DEADLINES, userWaitMs: 1.5 * 60_000 + 0.5 },
    { ...DEFAULT_TOOL_DEADLINES, packages: { p: { tools: { t: 0 } } } },
    { ...DEFAULT_TOOL_DEADLINES, packages: { p: { waitsForUser: "t" } } },
    { ...DEFAULT_TOOL_DEADLINES, packages: { p: [] } },
    { ...DEFAULT_TOOL_DEADLINES, packages: { p: { toolMs: "60000" } } },
  ];
  for (const value of refused) expect(parseToolDeadlinePolicy(value)).toBeUndefined();
});
