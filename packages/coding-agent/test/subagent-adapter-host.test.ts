import { describe, expect, it } from "vitest";
import {
  createSubagentAdapterBinding,
  createSubagentAdapterRegistration,
  createSubagentAdapterHost,
} from "../src/core/subagent-runtime.ts";

function host() {
  return createSubagentAdapterHost({
    resolveProfile: (cwd, trusted) => ({ name: `${trusted ? "trusted" : "global"}:${cwd}` }),
    resolveRoster: (cwd, trusted) => ({ key: `${trusted ? "trusted" : "global"}:${cwd}` }),
    projectPath: (domain, cwd) => `/state/${domain}/${cwd}`,
    surface: { board: "board", form: "form", toolCard: "tool-card", render: "render" },
  });
}

describe("SubagentAdapterHost", () => {
  it("reads trusted host policy and presentation seams without an extension", () => {
    const adapter = host();
    expect(adapter.profile("repo", true)).toEqual({ name: "trusted:repo" });
    expect(adapter.roster("repo", false)).toEqual({ key: "global:repo" });
    expect(adapter.projectPath("subagents", "repo")).toBe("/state/subagents/repo");
    expect(adapter.surface).toEqual({
      board: "board",
      form: "form",
      toolCard: "tool-card",
      render: "render",
    });
  });

  it("cancels tracked children before replacing a reload generation", async () => {
    const cancelled: string[] = [];
    const adapter = host();
    const first = await adapter.start("first");
    first.track("child-a", {
      cancel: () => {
        cancelled.push("child-a");
      },
    });

    const second = await adapter.start("reload");

    expect(first.signal.aborted).toBe(true);
    expect(second.generation).toBe(2);
    expect(cancelled).toEqual(["child-a"]);
  });

  it("shutdown cancels current generation once", async () => {
    const cancelled: string[] = [];
    const adapter = host();
    const session = await adapter.start("first");
    session.track("child-a", {
      cancel: () => {
        cancelled.push("child-a");
      },
    });

    const receipt = await adapter.shutdown();
    const repeat = await adapter.shutdown();

    expect(receipt?.cancelled.subagent).toBe(1);
    expect(cancelled).toEqual(["child-a"]);
    expect(repeat).toBeUndefined();
  });

  it("binds host policy once without loading an extension", () => {
    const binding = createSubagentAdapterBinding({
      resolveProfile: (cwd, trusted) => ({ name: `${trusted ? "trusted" : "global"}:${cwd}` }),
      resolveRoster: (cwd) => new Map([[cwd, { enabled: true }]]),
      projectPath: (domain, cwd) => `/state/${domain}/${cwd}`,
      board: { mount: "board" },
      form: { run: "form" },
    });

    const adapter = binding.create({ create: "card" }, { rule: "rule" });

    expect(adapter.profile("repo", true)).toEqual({ name: "trusted:repo" });
    expect(adapter.roster("repo", false)).toEqual(new Map([["repo", { enabled: true }]]));
    expect(adapter.projectPath("subagents", "repo")).toBe("/state/subagents/repo");
    expect(adapter.surface).toEqual({
      board: { mount: "board" },
      form: { run: "form" },
      toolCard: { create: "card" },
      render: { rule: "rule" },
    });
  });

  it("keeps default registration, cancellation, reload, and its pointer scoped to one host", async () => {
    const cancelled: string[] = [];
    const registration = createSubagentAdapterRegistration({
      resolveProfile: (cwd) => ({ name: cwd }),
      resolveRoster: () => new Map(),
      projectPath: (domain, cwd) => `/state/${domain}/${cwd}`,
      board: { mount: "board" },
      form: { run: "form" },
      toolCard: { create: "card" },
      render: { rule: "rule" },
    });

    expect(registration.pointer()).toBeUndefined();
    const first = registration.register();
    expect(registration.register()).toBe(first);
    expect(registration.pointer()).toBe(first);
    const live = await first.start("live");
    live.track("child", {
      cancel: () => {
        cancelled.push("child");
      },
    });
    const reload = await first.start("reload");

    expect(live.signal.aborted).toBe(true);
    expect(reload.generation).toBe(2);
    expect(cancelled).toEqual(["child"]);
    await registration.unregister();
    expect(registration.pointer()).toBeUndefined();
    expect(registration.register()).not.toBe(first);
  });
});
