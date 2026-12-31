import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { PluginHookTool, PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Autosaver, autosaveDir } from "../src/autosave.ts";
import { enter, holds, OFF } from "../src/mode.ts";
import { PlanMode, type Outcome } from "../src/mode-runtime.ts";
import { Effects, ModeStore } from "../src/mode-store.ts";
import { ModePanel } from "../src/mode-view.ts";

type EffectSpec = Parameters<Effects["run"]>[1];
type Action = PluginHostMethodMap["plugin.view.action"]["params"];

/** The host's state and presentation effects, in memory. */
class FakeEffects extends Effects {
  readonly state = new Map<string, { revision: string; value: PluginHostJson }>();
  readonly published: {
    status: string;
    phase: string;
    transition: string;
    controls: string[];
    approving: string[];
  }[] = [];
  failReads = false;
  startInPlan = false;
  auto = false;
  /** The folder autosave writes to; `undefined` is the setting off. */
  autosaveTo: string | undefined;
  readonly written: { path: string; expectedDigest: string | null; newText: string }[] = [];
  failWrite = false;
  constructor() {
    super({ package: { id: "plan" }, generation: "g" } as unknown as PluginHostInstance, () => {
      throw new Error("no host");
    });
  }
  override async startInPlanMode(): Promise<boolean> {
    return this.startInPlan;
  }
  override async autoApprove(): Promise<boolean> {
    return this.auto;
  }
  override async autosave(): Promise<string | undefined> {
    return this.autosaveTo === undefined ? undefined : autosaveDir(this.autosaveTo);
  }
  override async run(_occurrenceId: string, effect: EffectSpec): Promise<PluginHostJson> {
    if (effect.kind === "workspace.write") {
      if (this.failWrite) throw new Error("workspace.write: denied (declined)");
      this.written.push({
        path: effect.path,
        expectedDigest: effect.expectedDigest,
        newText: effect.newText,
      });
      return { digest: "x" };
    }
    if (effect.kind === "state.read") {
      if (this.failReads) throw new Error("state.read: refused");
      return this.state.get(effect.key) ?? { revision: null, value: null };
    }
    if (effect.kind === "state.compare-exchange") {
      const held = this.state.get(effect.key)?.revision ?? null;
      if (held !== effect.expectedRevision) throw new Error("state.compare-exchange: conflict");
      const revision = `r${this.state.size}-${held ?? "new"}`;
      this.state.set(effect.key, { revision, value: effect.value });
      return { revision };
    }
    if (effect.kind === "presentation.publish" && effect.delivery.kind === "panel") {
      const { root } = effect.delivery.view;
      const nodes = root.kind === "group" ? root.children : [];
      const text = (id: string) => {
        const node = nodes.find((child) => child.nodeId === id);
        return node?.kind === "text" ? node.text : "";
      };
      this.published.push({
        phase: text("phase").replace("Phase: ", ""),
        transition: /^Transition: (\d+)$/mu.exec(effect.delivery.view.fallback.text)?.[1] ?? "",
        status: text("status"),
        controls: nodes
          .filter((n) => n.kind === "button" || n.kind === "input")
          .map((n) => n.nodeId),
        approving: nodes.flatMap((n) =>
          n.kind === "button" && n.approves === true ? [n.nodeId] : [],
        ),
      });
      return { revision: `p${this.published.length}` };
    }
    throw new Error(`unexpected ${effect.kind}`);
  }
}

const scope = (runId = "run-1"): PluginHostScope => ({
  runtimeId: "rt",
  historyId: "h",
  sessionId: "s",
  profileId: "p",
  runId,
  operationId: `op-${runId}`,
  generation: "g",
  configRevision: "c",
});
const HOLD = "Plan mode holds edits until the plan is approved -- approve, revise or /plan off";
const PLAN = {
  title: "Rework login",
  steps: [{ text: "Change the check", files: ["a.ts"] }],
  risks: ["Sessions drop"],
};

function app(effects = new FakeEffects()) {
  const mode = new PlanMode(
    new ModeStore(effects),
    new ModePanel(effects, { registrationId: "reg", revision: "rev" }),
    new Autosaver(effects, "/ws", () => new Date("2026-03-04T05:06:07.890Z")),
  );
  const last = () => effects.published.at(-1);
  const edit: PluginHookTool = {
    kind: "edit",
    callId: "c",
    path: "a.ts",
    expectedRevision: "r",
    replacement: "x",
  };
  const read: PluginHookTool = { kind: "read", callId: "c", path: "a.ts", range: null };
  const tool = (call: PluginHookTool, runId?: string) =>
    mode.hook("occ", {
      phase: "tool.before_effect",
      scope: scope(runId),
      run: { kind: "root" },
      batchId: "b",
      tool: call,
    });
  const model = (runId?: string) =>
    mode.hook("occ", {
      phase: "model.before_request",
      scope: scope(runId),
      run: { kind: "root" },
      requestId: "q",
      instructions: ["base"],
    });
  const said = (text: string) => mode.command("occ", scope(), text);
  const press = (nodeId: string, value: Action["value"] = { kind: "press" }) =>
    mode.action({ occurrenceId: "occ", scope: scope(), nodeId, value } as unknown as Action);
  return { effects, mode, last, edit, read, tool, model, said, press };
}
const added = (outcome: Outcome) =>
  outcome.status === "replaced" ? outcome.value.instructions.slice(1).join("\n") : "";

it("startInPlanMode holds edits from a session's first request, and a recorded mode wins", async () => {
  const effects = new FakeEffects();
  effects.startInPlan = true;
  const t = app(effects);
  expect(await t.tool(t.edit)).toMatchObject({ status: "refused" });
  await t.said("off");
  expect(await t.tool(t.edit)).toEqual({ status: "unchanged" });
});

it("each command word makes its transition and publishes the panel with the controls that fit", async () => {
  const t = app();
  await t.said("");
  expect(t.last()).toMatchObject({ phase: "planning", controls: ["cancel"] });
  await t.mode.submit("occ", scope(), PLAN);
  expect(t.last()).toMatchObject({
    phase: "review",
    controls: ["feedback", "approve", "revise", "cancel"],
  });
  await t.said("revise cover logout");
  expect(t.last()).toMatchObject({ phase: "planning" });
  await t.mode.submit("occ", scope(), PLAN);
  await t.press("approve");
  expect(t.last()).toMatchObject({ phase: "approved", controls: ["cancel"] });
  await t.said("status");
  expect(t.last()?.phase).toBe("approved");
  await t.said("cancel");
  expect(t.last()).toMatchObject({ phase: "off", controls: [] });
});

it("the panel names each transition once and repeats it for a view that is only refreshed", async () => {
  const t = app();
  await t.said("status");
  expect(t.last()?.transition).toBe("0");
  await t.said("");
  await t.mode.submit("occ", scope(), PLAN);
  await t.press("feedback", { kind: "input", text: "cover logout" });
  await t.said("status");
  expect(t.last()?.transition).toBe("2");
  await t.press("approve");
  await t.press("approve");
  expect(t.last()?.transition).toBe("3");
  await t.said("cancel");
  await t.said("cancel");
  expect(t.last()?.transition).toBe("4");
  // The count survives a restart of the process: it is stored with the mode.
  const again = app(t.effects);
  await again.said("");
  expect(again.last()?.transition).toBe("5");
});

it("the word approve allows nothing: it brings up the panel, whose button says that it approves", async () => {
  const t = app();
  await t.said("");
  await t.mode.submit("occ", scope(), PLAN);
  await t.said("approve");
  expect(t.last()).toMatchObject({ phase: "review", approving: ["approve"] });
  expect(t.last()?.status).toContain("press Approve in this panel");
  expect(await t.tool(t.edit)).toMatchObject({ status: "refused" });
});

it("a transition the phase does not allow leaves the mode and says why in the panel", async () => {
  const t = app();
  await t.said("approve");
  expect(t.last()).toMatchObject({ phase: "off" });
  expect(t.last()?.status).toBe("Plan mode is off");
  await t.said("");
  await t.said("revise too soon");
  expect(t.last()).toMatchObject({ phase: "planning" });
  expect(t.last()?.status).toContain("no submitted plan");
});

it("the panel's buttons drive the same transitions, and Revise needs the typed feedback", async () => {
  const t = app();
  await t.said("");
  await t.mode.submit("occ", scope(), PLAN);
  await t.press("revise");
  expect(t.last()).toMatchObject({ phase: "review" });
  expect(t.last()?.status).toBe("Say what should change");
  await t.press("feedback", { kind: "input", text: "cover logout" });
  await t.press("revise");
  expect(t.last()?.phase).toBe("planning");
  expect(added(await t.model())).toContain("sent your plan back: cover logout");
  await t.mode.submit("occ", scope(), PLAN);
  await t.press("approve");
  expect(t.last()?.phase).toBe("approved");
  await t.press("cancel");
  expect(t.last()?.phase).toBe("off");
  await expect(t.press("unknown")).rejects.toThrow("Unsupported plan action");
});

it("holds edits and commands while planning or waiting, never reads, and explains once per run", async () => {
  const t = app();
  expect(await t.tool(t.edit)).toEqual({ status: "unchanged" });
  expect(await t.model()).toEqual({ status: "unchanged" });
  await t.said("");
  expect(await t.tool(t.edit)).toEqual({ status: "refused", reason: "policy", message: HOLD });
  expect(await t.tool(t.read)).toEqual({ status: "unchanged" });
  // The hook may run twice for one request: both carry the explanation, a later run does not.
  expect(added(await t.model())).toContain("refused your edit a.ts call");
  expect(added(await t.model())).toContain("refused your edit a.ts call");
  expect(added(await t.model("run-2"))).not.toContain("refused your");
  await t.mode.submit("occ", scope(), PLAN);
  expect(await t.tool(t.edit)).toEqual({ status: "refused", reason: "policy", message: HOLD });
  expect(added(await t.model())).toContain('"Rework login" is waiting');
});

const call = (source: "mcp" | "plugin", readOnly: boolean): PluginHookTool => ({
  kind: "mcp-tool",
  callId: "c",
  source,
  owner: source === "mcp" ? "server-digest" : "git",
  alias: source === "mcp" ? "mcp_1" : "git__commit",
  arguments: { message: "x" },
  readOnly,
});

it("holds MCP and package tools that are not read-only while planning or waiting, and says which", async () => {
  const t = app();
  expect(await t.tool(call("mcp", false))).toEqual({ status: "unchanged" });
  await t.said("");
  for (const source of ["mcp", "plugin"] as const) {
    expect(await t.tool(call(source, false))).toEqual({
      status: "refused",
      reason: "policy",
      message: HOLD,
    });
    expect(await t.tool(call(source, true))).toEqual({ status: "unchanged" });
  }
  expect(added(await t.model())).toContain("refused your mcp-tool git git__commit call");
  await t.mode.submit("occ", scope(), PLAN);
  expect(await t.tool(call("mcp", false))).toEqual({
    status: "refused",
    reason: "policy",
    message: HOLD,
  });
  await t.press("approve");
  expect(await t.tool(call("mcp", false))).toEqual({ status: "unchanged" });
});

it("approval releases the hold and pins the plan in every request until it is cancelled", async () => {
  const t = app();
  await t.said("");
  await t.mode.submit("occ", scope(), PLAN);
  await t.press("approve");
  expect(await t.tool(t.edit)).toEqual({ status: "unchanged" });
  for (const run of ["run-1", "run-2", "run-9"])
    expect(added(await t.model(run))).toContain("1. Change the check [files: a.ts]");
  await t.said("cancel");
  expect(await t.model()).toEqual({ status: "unchanged" });
});

it("the agent's plan outside plan mode, after approval or malformed comes back as a refusal card", async () => {
  const t = app();
  const refused = async (input: unknown) =>
    (await t.mode.submit("occ", scope(), input)) as { summary: string; text: string };
  expect(await refused(PLAN)).toMatchObject({
    summary: "Plan not submitted",
    text: expect.stringContaining("off"),
  });
  await t.said("");
  expect(await refused({ title: "x", steps: [] })).toMatchObject({ summary: "Plan not submitted" });
  expect(await t.mode.submit("occ", scope(), PLAN)).toMatchObject({
    type: "plan",
    columns: ["#", "Step", "Files"],
    rows: [["1", "Change the check", "a.ts"]],
  });
  await t.press("approve");
  expect(await refused(PLAN)).toMatchObject({ text: expect.stringContaining("already approved") });
});

it("a plan mode and its plan survive the package process restarting", async () => {
  const first = app();
  await first.said("fix login");
  await first.mode.submit("occ", scope(), PLAN);
  await first.press("approve");
  const second = app(first.effects);
  expect(added(await second.model())).toContain("Rework login");
  await second.said("status");
  expect(second.last()).toMatchObject({ phase: "approved" });
});

it("an unreadable state holds edits and commands but not reads, and tells the agent", async () => {
  const ok = app();
  expect(await ok.tool(ok.edit)).toEqual({ status: "unchanged" });
  const effects = new FakeEffects();
  effects.failReads = true;
  const t = app(effects);
  expect(await t.tool(t.edit)).toMatchObject({
    status: "refused",
    reason: "policy",
    message: expect.stringContaining("state.read: refused"),
  });
  expect(await t.tool(t.read)).toEqual({ status: "unchanged" });
  expect(added(await t.model())).toContain("Plan mode could not be read");
  await expect(t.said("")).rejects.toThrow("state.read");
});

it("never touches the conversation messages", async () => {
  const t = app();
  await t.said("");
  const input: PluginTransformInput = {
    phase: "message.before_request",
    scope: scope(),
    run: { kind: "root" },
    messages: [],
  };
  expect(await t.mode.hook("occ", input)).toEqual({ status: "unchanged" });
});

it("autosave is off by default: nothing is written", async () => {
  const t = app();
  await t.said("");
  await t.mode.submit("occ", scope(), PLAN);
  await t.press("approve");
  expect(t.effects.written).toEqual([]);
});

it("submitting writes nothing, even with autosave on; approving saves the plan, a later approval replaces the file", async () => {
  const effects = new FakeEffects();
  effects.autosaveTo = "notes/plans";
  const t = app(effects);
  await t.said("");
  await t.mode.submit("occ", scope(), PLAN);
  expect(effects.written).toEqual([]);
  expect(t.last()?.phase).toBe("review");
  await t.press("approve");
  const [first] = effects.written;
  expect(first).toMatchObject({
    path: join("/ws", "notes/plans/20260304-050607-rework-login.md"),
    expectedDigest: null,
  });
  expect(first?.newText).toContain("# Rework login");
  expect(first?.newText).toContain("Status: approved");
  expect(first?.newText).toContain("1. Change the check\n   Files: a.ts");
  expect(first?.newText).toContain("- Sessions drop");
  expect(t.last()?.status).toContain("Saved to notes/plans/20260304-050607-rework-login.md");
  await t.said("");
  await t.mode.submit("occ", scope(), PLAN);
  await t.press("approve");
  expect(effects.written).toHaveLength(2);
  expect(effects.written[1]?.path).toBe(first?.path);
  expect(effects.written[1]?.expectedDigest).toBe(
    createHash("sha256")
      .update(first?.newText ?? "")
      .digest("hex"),
  );
});

it("submit stays callable in plan mode: the manifest declares it read-only, which the mode lets through", async () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
  ) as { tools: { contributionId: string; consent: { readOnly?: boolean } }[] };
  const submit = manifest.tools.find((tool) => tool.contributionId === "submit");
  expect(submit?.consent.readOnly).toBe(true);
  expect(
    holds(enter(OFF), { kind: "mcp-tool", readOnly: true } as Parameters<typeof holds>[1]),
  ).toBe(false);
  expect(
    holds(enter(OFF), { kind: "mcp-tool", readOnly: false } as Parameters<typeof holds>[1]),
  ).toBe(true);
});

it("a blank folder means .sypi/plans; a folder outside the workspace writes nothing and says so", async () => {
  const blank = new FakeEffects();
  blank.autosaveTo = "";
  const one = app(blank);
  await one.said("");
  await one.mode.submit("occ", scope(), PLAN);
  await one.press("approve");
  expect(blank.written[0]?.path).toBe(join("/ws", ".sypi/plans/20260304-050607-rework-login.md"));

  for (const outside of ["/etc", "../elsewhere", "plans/../../x", "a\\b"]) {
    const effects = new FakeEffects();
    effects.autosaveTo = outside;
    const t = app(effects);
    await t.said("");
    await t.mode.submit("occ", scope(), PLAN);
    await t.press("approve");
    expect(effects.written).toEqual([]);
    expect(t.last()?.status).toContain("Autosave failed");
    expect(t.last()?.phase).toBe("approved");
  }
});

it("a refused write is reported in the panel and never fails the transition", async () => {
  const effects = new FakeEffects();
  effects.autosaveTo = "plans";
  effects.failWrite = true;
  const t = app(effects);
  await t.said("");
  await t.mode.submit("occ", scope(), PLAN);
  await t.press("approve");
  expect(t.last()).toMatchObject({ phase: "approved" });
  expect(t.last()?.status).toContain("Autosave failed");
});

it("a planning turn that ends without a plan is sent back once per round; other phases and continued turns settle", async () => {
  const t = app();
  expect(await t.mode.settle("occ", "s", 0)).toEqual({ decision: "settle" });
  await t.said("");
  expect(await t.mode.settle("occ", "s", 1)).toEqual({ decision: "settle" });
  expect(await t.mode.settle("occ", "s", 0)).toMatchObject({ decision: "continue" });
  expect(await t.mode.settle("occ", "s", 0)).toEqual({ decision: "settle" });
  await t.mode.submit("occ", scope(), PLAN);
  expect(await t.mode.settle("occ", "s", 0)).toEqual({ decision: "settle" });
  await t.said("revise tighter");
  expect(await t.mode.settle("occ", "s", 0)).toMatchObject({ decision: "continue" });
});

it("autoApprove approves a submitted plan at once and lifts the hold; off, the plan waits", async () => {
  const waits = app();
  await waits.said("");
  expect(await waits.mode.submit("occ", scope(), PLAN)).toMatchObject({
    meta: [{ value: "Awaiting approval" }, expect.anything()],
  });
  const effects = new FakeEffects();
  effects.auto = true;
  const t = app(effects);
  await t.said("");
  expect(await t.mode.submit("occ", scope(), PLAN)).toMatchObject({
    meta: [{ key: "State", value: "Approved" }],
  });
  expect(t.last()?.phase).toBe("approved");
  expect(await t.tool(t.edit)).toEqual({ status: "unchanged" });
});

it("plan mode holds a child run's edits by the mode of the session that delegated", async () => {
  const t = app();
  await t.said("");
  const child = {
    kind: "child",
    rootSessionId: "s",
    owner: { origin: "o", packageId: "p", contributionId: "c" },
  } as const;
  expect(
    await t.mode.hook("occ", {
      phase: "tool.before_effect",
      scope: { ...scope("child-run"), sessionId: "child-session" },
      run: child,
      batchId: "b",
      tool: t.edit,
    }),
  ).toMatchObject({ status: "refused" });
});

it("lists a subagent's held calls to the agent until the mode ends", async () => {
  const t = app();
  await t.said("");
  const run = {
    kind: "child",
    rootSessionId: "s",
    owner: { origin: "o", packageId: "p", contributionId: "c" },
  } as const;
  const held = () =>
    t.mode.hook("occ", {
      phase: "tool.before_effect",
      scope: { ...scope("child-run"), sessionId: "child-session" },
      run,
      batchId: "b",
      tool: t.edit,
    });
  expect(await held()).toMatchObject({ status: "refused" });
  await held();
  const listed = added(await t.model());
  expect(listed.split("- edit a.ts")).toHaveLength(2);
  await t.said("off");
  await t.said("");
  expect(added(await t.model())).not.toContain("- edit a.ts");
});
