import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import { loadAgentDefs, parseAgentDef } from "./agentdefs.ts";
import { AgentManager, type AgentHandle, type ManagerDeps, renderPill } from "./manager.ts";
import extension, { registerSubagents, type SubagentWiring } from "./index.ts";

const DEF_MD = `---
name: reviewer
description: Reviews diffs
tools: [read, grep]
permissions: readonly
model: claude-sonnet-5
---
You are a code reviewer. Be terse.
`;

describe("subagents agentdefs", () => {
  it("parses frontmatter and body", () => {
    const def = parseAgentDef(DEF_MD, "fallback");
    expect(def.name).toBe("reviewer");
    expect(def.description).toBe("Reviews diffs");
    expect(def.tools).toEqual(["read", "grep"]);
    expect(def.permissions).toBe("readonly");
    expect(def.model).toBe("claude-sonnet-5");
    expect(def.prompt).toBe("You are a code reviewer. Be terse.");
  });

  it("falls back to the filename when name is absent", () => {
    expect(parseAgentDef("no frontmatter here", "helper").name).toBe("helper");
  });

  it("lets project defs override user defs by name", () => {
    const root = mkdtempSync(join(tmpdir(), "jardopi-agents-"));
    const userDir = join(root, "user");
    const projectDir = join(root, "project");
    mkdirSync(userDir);
    mkdirSync(projectDir);
    writeFileSync(join(userDir, "reviewer.md"), DEF_MD);
    writeFileSync(
      join(projectDir, "reviewer.md"),
      "---\nname: reviewer\ndescription: Project one\n---\nProject prompt",
    );
    const defs = loadAgentDefs(userDir, projectDir);
    expect(defs.get("reviewer")?.description).toBe("Project one");
    rmSync(root, { recursive: true, force: true });
  });
});

describe("subagents pill", () => {
  it("renders glyph + count, empty when idle", () => {
    expect(renderPill([])).toBeUndefined();
    expect(
      renderPill([
        {
          id: "a",
          name: "n",
          task: "t",
          worktree: "w",
          status: "running",
          summary: "s",
          startedAt: 0,
        },
      ]),
    ).toBe("◇ 1 agent");
    expect(
      renderPill([
        {
          id: "a",
          name: "n",
          task: "t",
          worktree: "w",
          status: "running",
          summary: "s",
          startedAt: 0,
        },
        {
          id: "b",
          name: "n",
          task: "t",
          worktree: "w",
          status: "needs-approval",
          summary: "s",
          startedAt: 1,
        },
      ]),
    ).toBe("◆ 2 agents");
  });
});

interface FakeDeps {
  deps: ManagerDeps;
  gitCalls: Array<{ args: string[]; cwd: string }>;
  changes: number;
  finish: (ok: boolean) => void;
}

const noopResolve = (_value: { ok: boolean }): void => {};

function fakeManagerDeps(): FakeDeps {
  const gitCalls: Array<{ args: string[]; cwd: string }> = [];
  let resolveWait: (value: { ok: boolean }) => void = noopResolve;
  const state = { changes: 0 };
  const deps: ManagerDeps = {
    repoRoot: "/repo",
    worktreeRoot: "/repo/.wt",
    git: async (args, cwd) => {
      gitCalls.push({ args: [...args], cwd });
    },
    launch: (): AgentHandle => ({
      wait: new Promise((resolve) => {
        resolveWait = resolve;
      }),
      cancel: () => {},
    }),
    summarize: async (record) => `reading ${record.name}`,
    now: () => 100,
    idFor: (ordinal) => `agent-${ordinal + 1}`,
    onChange: () => {
      state.changes += 1;
    },
  };
  return {
    deps,
    gitCalls,
    get changes() {
      return state.changes;
    },
    finish: (ok) => resolveWait({ ok }),
  };
}

describe("subagents AgentManager", () => {
  it("spawns into a worktree, tracks, summarizes, and completes", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    const def = parseAgentDef(DEF_MD, "reviewer");

    const record = await manager.spawn(def, "review the auth diff");
    expect(record.id).toBe("agent-1");
    expect(record.status).toBe("running");
    expect(fake.gitCalls[0]).toEqual({
      args: ["worktree", "add", "--detach", "/repo/.wt/agent-1"],
      cwd: "/repo",
    });
    expect(manager.pill()).toBe("◇ 1 agent");

    await manager.refreshSummary("agent-1");
    expect(manager.status("agent-1")?.summary).toBe("reading reviewer");

    fake.finish(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(manager.status("agent-1")?.status).toBe("done");
    expect(manager.pill()).toBeUndefined();
  });

  it("flips the pill to ◆ when an agent needs approval", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    await manager.spawn(parseAgentDef(DEF_MD, "reviewer"), "task");
    manager.markNeedsApproval("agent-1");
    expect(manager.pill()).toBe("◆ 1 agent");
  });
});

function testWiring(): SubagentWiring {
  return {
    loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
    managerFor: (cwd, onPill) =>
      new AgentManager({
        repoRoot: cwd,
        worktreeRoot: `${cwd}/.wt`,
        git: async () => {},
        launch: () => ({ wait: new Promise(() => {}), cancel: () => {} }),
        summarize: async () => "working",
        now: () => 0,
        idFor: (ordinal) => `agent-${ordinal + 1}`,
        onChange: (records) => onPill(renderPill(records)),
      }),
  };
}

describe("subagents tool + command", () => {
  it("spawns, lists, statuses, and drives the pill", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());

    const spawned = await h.callTool("agent", {
      op: "spawn",
      name: "reviewer",
      task: "review diff",
    });
    const id = (spawned.details as { id: string }).id;
    expect(id).toBe("agent-1");
    expect(h.statuses.get("subagents")).toBe("◇ 1 agent");

    const list = await h.callTool("agent", { op: "list" });
    expect(list.content[0]?.text).toContain("agent-1");

    const status = await h.callTool("agent", { op: "status", id: "agent-1" });
    expect(status.content[0]?.text).toContain("reviewer");

    await h.runCommand("agents");
    expect(h.notifications.at(-1)?.message).toContain("agent-1");
  });

  it("errors on unknown def and missing args", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    expect((await h.callTool("agent", { op: "spawn", name: "ghost", task: "x" })).isError).toBe(
      true,
    );
    expect((await h.callTool("agent", { op: "spawn", name: "reviewer" })).isError).toBe(true);
    expect((await h.callTool("agent", { op: "status" })).isError).toBe(true);
  });

  it("keeps driving the pill through the live ctx after a session_start (reload)", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    // A reload re-fires session_start with a fresh ctx; the pill must follow it.
    await h.emit("session_start", { type: "session_start", reason: "reload" });
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    expect(h.statuses.get("subagents")).toBe("◇ 1 agent");
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });
});
