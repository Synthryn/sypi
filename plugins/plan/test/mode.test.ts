import { expect, it } from "vitest";
import type { PluginHookTool } from "@synthryn/sypi/sdk/hooks";
import {
  OFF,
  ModeError,
  approve,
  cancel,
  enter,
  holds,
  instruction,
  label,
  parseMode,
  parsePlan,
  revise,
  submit,
  type Mode,
  type ModePlan,
} from "../src/mode.ts";

const plan: ModePlan = {
  title: "Rework login",
  steps: [
    { text: "Read the session code", files: ["src/session.ts"] },
    { text: "Change the check", files: [] },
  ],
  risks: ["Sessions drop"],
};
const planning = enter(OFF);
const review = submit(planning, plan);
const approved = approve(review);
const byPhase: Record<Mode["phase"], Mode> = { off: OFF, planning, review, approved };

it("walks off → planning → review → approved; cancel leaves, revise sends the plan back", () => {
  expect(planning).toMatchObject({ phase: "planning", plan: null });
  expect(review).toMatchObject({ phase: "review", plan });
  expect(approved).toMatchObject({ phase: "approved", plan });
  expect(cancel(review)).toMatchObject({ phase: "off", plan: null });
  expect(cancel(OFF)).toBe(OFF);
  expect(revise(review, "Cover logout")).toMatchObject({
    phase: "planning",
    feedback: "Cover logout",
    plan,
  });
});
it("keeps the objective, ignores a second start, and starts afresh from an approved plan", () => {
  expect(enter(OFF, "  fix login  ").objective).toBe("fix login");
  expect(enter(planning, "other")).toBe(planning);
  expect(enter(review)).toBe(review);
  expect(enter(approved, "next")).toMatchObject({
    phase: "planning",
    objective: "next",
    plan: null,
  });
});

it.each([
  ["a plan while off", () => submit(OFF, plan), "Plan mode is off"],
  ["a plan once approved", () => submit(approved, plan), "already approved"],
  ["approving before a plan exists", () => approve(planning), "has not submitted"],
  ["approving while off", () => approve(OFF), "Plan mode is off"],
  ["approving twice", () => approve(approved), "already approved"],
  ["revising before a plan exists", () => revise(planning, "x"), "no submitted plan"],
  ["revising an approved plan", () => revise(approved, "x"), "no submitted plan"],
  ["revising with nothing said", () => revise(review, "  "), "Say what should change"],
  ["a start with too long an objective", () => enter(OFF, "x".repeat(2001)), "under 2000 bytes"],
])("refuses %s with a reason", (_name, attempt, reason) => {
  expect(attempt).toThrow(ModeError);
  expect(attempt).toThrow(reason);
});

it("a second plan replaces the one waiting for the decision", () => {
  const other = { ...plan, title: "Other" };
  expect(submit(review, other).plan?.title).toBe("Other");
});

const tool = (kind: PluginHookTool["kind"]): PluginHookTool => {
  const base = { callId: "c" };
  switch (kind) {
    case "command":
      return { ...base, kind, executable: "rm", argv: ["-rf", "x"], cwd: ".", why: "" };
    case "read":
      return { ...base, kind, path: "a.ts", range: null };
    case "search":
      return {
        ...base,
        kind,
        path: "a.ts",
        query: "q",
        range: { offset: 0, length: 1 },
        maxResults: 1,
      };
    case "workspace-search":
      return {
        ...base,
        kind,
        input: { callId: "c", query: "q", excludes: [], maxFiles: 1, maxBytes: 1, maxResults: 1 },
      };
    case "edit":
      return { ...base, kind, path: "a.ts", expectedRevision: "r", replacement: "x" };
    case "write":
      return { ...base, kind, path: "a.ts", mode: "create", expectedRevision: null, content: "x" };
    case "skill-resource":
      return { ...base, kind, skillId: "s", path: "p" };
    case "mcp-tool":
      return {
        ...base,
        kind,
        source: "mcp",
        owner: "server-digest",
        alias: "mcp_1",
        arguments: { path: "a.ts" },
        readOnly: false,
      };
  }
};

it.each(["planning", "review"] as const)(
  "%s holds edits, writes and commands and lets research through",
  (phase) => {
    const held = ["edit", "write", "command"] as const;
    const free = ["read", "search", "workspace-search", "skill-resource"] as const;
    for (const kind of held) expect(holds(byPhase[phase], tool(kind)), kind).toBe(true);
    for (const kind of free) expect(holds(byPhase[phase], tool(kind)), kind).toBe(false);
  },
);

it.each(["off", "approved"] as const)("%s holds nothing", (phase) => {
  for (const kind of ["edit", "write", "command", "read"] as const)
    expect(holds(byPhase[phase], tool(kind)), kind).toBe(false);
});

it("names a held call by its kind and target", () => {
  expect(label(tool("command"))).toBe("command rm -rf x");
  expect(label(tool("edit"))).toBe("edit a.ts");
  // Cut inside a two-unit character, the panel that lists the call could not be published.
  const cut = label({ ...tool("edit"), path: `${"a".repeat(154)}\u{1F600}` } as PluginHookTool);
  expect(cut.isWellFormed()).toBe(true);
});

it("holds an MCP or package call unless it is read-only, in the phases that hold anything", () => {
  const call = (readOnly: boolean) => ({ ...tool("mcp-tool"), readOnly }) as PluginHookTool;
  for (const phase of ["planning", "review"] as const) {
    expect(holds(byPhase[phase], call(false)), phase).toBe(true);
    expect(holds(byPhase[phase], call(true)), phase).toBe(false);
  }
  for (const phase of ["off", "approved"] as const)
    expect(holds(byPhase[phase], call(false))).toBe(false);
  expect(label(call(false))).toBe("mcp-tool server-digest mcp_1");
});

it("tells the agent the rules while planning, what to fix after a send-back, and to wait in review", () => {
  expect(instruction(OFF)).toBeUndefined();
  const asked = instruction(enter(OFF, "fix login")) ?? "";
  expect(asked).toContain("refused until the user approves");
  expect(asked).toContain("What the user wants planned: fix login");
  expect(instruction(revise(review, "Cover logout"))).toContain(
    "sent your plan back: Cover logout",
  );
  expect(instruction(review)).toContain('"Rework login" is waiting');
  expect(instruction(planning, "edit a.ts")).toContain("refused your edit a.ts call");
  expect(instruction(OFF, "edit a.ts")).toBeUndefined();
});

it("pins the approved plan with its steps, files and risks and asks for the todo list", () => {
  const text = instruction(approved) ?? "";
  expect(text).toContain("1. Read the session code [files: src/session.ts]");
  expect(text).toContain("2. Change the check");
  expect(text).not.toContain("2. Change the check [files");
  expect(text).toContain("- Sessions drop");
  expect(text).toContain('call the todo tool with op init: one phase named "Rework login"');
});

it("checks a submitted plan against the limits and trims it", () => {
  expect(parsePlan({ title: " T ", steps: [{ text: " a " }] })).toEqual({
    title: "T",
    steps: [{ text: "a", files: [] }],
    risks: [],
  });
  for (const bad of [
    null,
    { title: "T" },
    { title: "", steps: [{ text: "a" }] },
    { title: "T", steps: [] },
    { title: "T", steps: Array.from({ length: 21 }, () => ({ text: "a" })) },
    { title: "T", steps: [{ text: "" }] },
    { title: "T", steps: [{ text: "a", files: Array.from({ length: 9 }, () => "f") }] },
    { title: "T", steps: [{ text: "a" }], risks: [1] },
    {
      title: "T",
      steps: Array.from({ length: 20 }, () => ({
        text: "a".repeat(240),
        files: ["f".repeat(120)],
      })),
    },
  ])
    expect(() => parsePlan(bad)).toThrow(ModeError);
});

it("every real transition counts one more, and a refused or repeated one does not", () => {
  expect([OFF, planning, review, approved].map((mode) => mode.transition)).toEqual([0, 1, 2, 3]);
  expect(enter(planning)).toBe(planning);
  expect(revise(review, "Cover logout").transition).toBe(3);
  expect(cancel(approved).transition).toBe(4);
  expect(enter(cancel(approved)).transition).toBe(5);
  expect(parseMode({ ...review, transition: undefined }).transition).toBe(0);
  expect(() => parseMode({ ...review, transition: -1 })).toThrow("retained unchanged");
  expect(() => parseMode({ ...review, transition: "2" })).toThrow("retained unchanged");
});

it("stored data round-trips and invalid data is refused, not repaired", () => {
  const modes = Object.values(byPhase);
  expect(modes.map((mode) => parseMode(JSON.parse(JSON.stringify(mode))))).toEqual(modes);
  expect(parseMode(null)).toBe(OFF);
  expect(() => parseMode({ ...review, schemaVersion: 2 })).toThrow("retained unchanged");
  expect(() => parseMode({ ...review, phase: "done" })).toThrow("retained unchanged");
  expect(() => parseMode({ ...review, plan: null })).toThrow("retained unchanged");
});

it("lets delegation through, since a child's own edits are held, but not an external agent", () => {
  const delegate = (args: Record<string, unknown> | null) =>
    ({
      ...tool("mcp-tool"),
      source: "plugin",
      owner: "subagents",
      alias: "subagents__delegate-tool",
      arguments: args,
      readOnly: false,
    }) as PluginHookTool;
  const holding = byPhase.planning;
  expect(holds(holding, delegate({ role: "scout", task: "read" }))).toBe(false);
  expect(holds(holding, delegate({ backend: "acp", task: "fix" }))).toBe(true);
  expect(holds(holding, delegate({ tasks: [{ task: "fix", backend: "acp" }] }))).toBe(true);
  expect(holds(holding, delegate(null))).toBe(true);
});
