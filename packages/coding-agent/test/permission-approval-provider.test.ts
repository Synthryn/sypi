import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createPermissionApprovalHost,
  readPermissionApprovalConfig,
} from "../src/core/permission-approval-provider.ts";
import { canAutoApprovePermission } from "../src/core/permission-auto-approval.ts";
import { normalize } from "../src/core/permission-command-guard.ts";
import { PermissionRulesetStore } from "../src/core/permission-ruleset-store.ts";

const root = mkdtempSync(join(tmpdir(), "sypi-approval-provider-"));
const agentDir = join(root, "state");
const cwd = join(root, "project");

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
});

it("uses trusted approval settings only", () => {
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  writeFileSync(
    join(agentDir, "profiles", "trusted.json"),
    JSON.stringify({ approval: { posture: "copilot", autoApprove: ["src/**"] } }),
  );
  mkdirSync(join(cwd, ".sypi"), { recursive: true });
  writeFileSync(
    join(cwd, ".sypi", "profile.json"),
    JSON.stringify({ approval: { posture: "autopilot" } }),
  );
  const options = { cwd, agentDir, projectTrusted: false };
  expect(readPermissionApprovalConfig(options)).toEqual({
    posture: "copilot",
    autoApprove: ["src/**"],
  });
  expect(readPermissionApprovalConfig({ ...options, projectTrusted: true })).toEqual({
    posture: "autopilot",
    autoApprove: ["src/**"],
  });
});

it("fails closed on malformed settings", () => {
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  writeFileSync(
    join(agentDir, "profiles", "trusted.json"),
    JSON.stringify({ approval: { posture: "unsafe" } }),
  );
  expect(readPermissionApprovalConfig({ cwd, agentDir, projectTrusted: false })).toEqual({
    posture: "suggest",
    autoApprove: [],
  });
});

it("creates the host session construction binds, with live host trust", async () => {
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  writeFileSync(
    join(agentDir, "profiles", "trusted.json"),
    JSON.stringify({ permissions: "global", approval: { posture: "copilot" } }),
  );
  mkdirSync(join(cwd, ".sypi"), { recursive: true });
  writeFileSync(
    join(cwd, ".sypi", "profile.json"),
    JSON.stringify({ permissions: "trusted", approval: { posture: "autopilot" } }),
  );
  let trusted = false;
  const host = createPermissionApprovalHost({ cwd, agentDir, isProjectTrusted: () => trusted });
  expect(await host.operate({ op: "resolve", cwd, projectTrusted: false })).toEqual({
    op: "resolve",
    posture: "copilot",
    ruleset: "global",
  });
  trusted = true;
  expect(await host.operate({ op: "resolve", cwd, projectTrusted: true })).toEqual({
    op: "resolve",
    posture: "autopilot",
    ruleset: "trusted",
  });
});

it("does not persist an approval into a ruleset changed while prompting", async () => {
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  writeFileSync(
    join(agentDir, "profiles", "trusted.json"),
    JSON.stringify({ permissions: "global" }),
  );
  mkdirSync(join(cwd, ".sypi"), { recursive: true });
  writeFileSync(join(cwd, ".sypi", "profile.json"), JSON.stringify({ permissions: "project" }));
  let trusted = false;
  const remembered: string[] = [];
  const host = createPermissionApprovalHost({
    cwd,
    agentDir,
    isProjectTrusted: () => trusted,
    remember: async (operation) => {
      remembered.push(operation.ruleset);
      return true;
    },
  });

  expect(await host.operate({ op: "resolve", cwd, projectTrusted: false })).toMatchObject({
    ruleset: "global",
  });
  trusted = true;
  await expect(
    host.operate({ op: "remember", ruleset: "global", rule: { action: "allow", tool: "bash" } }),
  ).resolves.toEqual({ op: "remember", written: false });
  expect(remembered).toEqual([]);
});

it("routes approval callbacks and rejects malformed callback results", async () => {
  const calls: string[] = [];
  const host = createPermissionApprovalHost({
    cwd,
    agentDir,
    isProjectTrusted: () => false,
    autoApprove: (operation) => {
      calls.push(operation.commands[0]?.text ?? "none");
      return true;
    },
    prompt: async () => "bad-choice",
    remember: async () => true,
    clearLedger: (operation) => {
      calls.push(operation.reason);
    },
  });
  const commands = normalize("npm test");
  expect(
    await host.operate({
      op: "autoApprove",
      cwd,
      query: { tool: "bash", command: "npm test" },
      commands,
    }),
  ).toEqual({ op: "autoApprove", allowed: true });
  expect(
    await host.operate({
      op: "prompt",
      title: "approve",
      query: { tool: "bash" },
      options: ["allow"],
    }),
  ).toEqual({ op: "prompt" });
  expect(
    await host.operate({ op: "remember", ruleset: "trusted", rule: { action: "allow" } }),
  ).toEqual({ op: "remember", written: true });
  expect(await host.operate({ op: "clearLedger", reason: "rearmed" })).toEqual({
    op: "clearLedger",
  });
  expect(calls).toEqual(["npm test", "rearmed"]);
});

it("keeps normal-session auto approval local and persists remembered rules", () => {
  mkdirSync(cwd, { recursive: true });
  const config = { posture: "autopilot" as const, autoApprove: [] };
  const clean = { tainted: false } as const;
  expect(
    canAutoApprovePermission(config, { tool: "write", path: "note.txt" }, [], cwd, clean),
  ).toBe(true);
  expect(
    canAutoApprovePermission(
      config,
      { tool: "bash", command: "curl https://example.test" },
      normalize("curl https://example.test"),
      cwd,
      clean,
    ),
  ).toBe(false);
  const directory = join(agentDir, "permissions");
  mkdirSync(directory, { recursive: true });
  const store = new PermissionRulesetStore({ directory: () => directory });
  store.append("personal", { action: "allow", tool: "write" });
  expect(readFileSync(store.path("personal"), "utf8")).toBe('{"action":"allow","tool":"write"}\n');
  expect(store.load("personal")).toEqual([{ action: "allow", tool: "write" }]);
});
