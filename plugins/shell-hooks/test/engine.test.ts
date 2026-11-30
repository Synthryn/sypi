import { describe, expect, it } from "vitest";
import type { PluginObserverInput, PluginTransformInput } from "sypi/sdk/hooks";
import type { PluginHostScope } from "sypi/sdk/host";
import { grantOf, settings, type Settings } from "../src/config.ts";
import { Engine, type Reply } from "../src/engine.ts";
import type { Invocation, Outcome } from "../src/run.ts";

const scope = (operationId = "op", configRevision = "rev"): PluginHostScope =>
  ({
    runtimeId: "r",
    historyId: "h",
    sessionId: "s",
    profileId: "p",
    runId: "run",
    operationId,
    generation: "g",
    configRevision,
  }) as PluginHostScope;

type Hooks = Record<string, unknown>[];
/** A hook as the user writes it, with the grant for exactly what it says. */
const granted = (hook: Record<string, unknown>) => ({
  ...hook,
  grant: grantOf({
    event: hook["event"] as never,
    matcher: (hook["matcher"] ?? []) as string[],
    command: hook["command"] as string[],
  }),
});

const done = (stdout = "", exit = 0, extra: Partial<Outcome> = {}): Outcome => ({
  exit,
  stdout,
  stderr: "",
  ms: 5,
  timedOut: false,
  ...extra,
});

function setup(hooks: Hooks, answer: (call: Invocation) => Outcome, extra: object = {}) {
  const ran: Invocation[] = [];
  const config: { value: Settings } = { value: settings({ hooks, ...extra }) };
  const engine = new Engine({
    workspace: "/work",
    settings: async () => config.value,
    publish: async () => {},
    run: async (call) => {
      ran.push(call);
      return answer(call);
    },
  });
  return { engine, ran, config };
}

const tool = (callId: string, path: string): PluginTransformInput => ({
  phase: "tool.before_effect",
  scope: scope(),
  run: { kind: "root" },
  batchId: "b",
  tool: { kind: "edit", callId, path: `/work/${path}`, expectedRevision: "x", replacement: "new" },
});
const request = (id: string, instructions: string[] = []): PluginTransformInput => ({
  phase: "model.before_request",
  scope: scope(id),
  run: { kind: "root" },
  requestId: id,
  instructions,
});
const prompt = (id: string, text: string): PluginTransformInput => ({
  phase: "message.before_request",
  scope: scope(),
  run: { kind: "root" },
  messages: [{ id, role: "user", text }],
});
const event = (phase: "tool.completed" | "tool.failed" | "run.settled", relatedId: string | null) =>
  ({
    phase,
    context: { kind: "operation", scope: scope() },
    eventId: "e",
    revision: "1",
    outcome: "completed",
    relatedId,
    subject: { kind: "none" },
  }) as PluginObserverInput;
const instructions = (reply: Reply) =>
  reply.status === "replaced" ? (reply.value.instructions as string[]) : [];

describe("pre-tool", () => {
  const guard = granted({
    id: "guard",
    event: "pre-tool",
    matcher: ["src/**"],
    command: ["check"],
  });

  it("refuses with the hook's message on exit 2, and lets calls outside the matcher through", async () => {
    const { engine, ran } = setup([guard], () => ({ ...done("", 2), stderr: "src is frozen" }));
    const blocked = await engine.handle("o", tool("c1", "src/a.ts"));
    expect(blocked).toMatchObject({
      status: "refused",
      message: expect.stringContaining("src is frozen"),
    });
    expect(await engine.handle("o", tool("c2", "docs/a.md"))).toEqual({ status: "unchanged" });
    expect(ran).toHaveLength(1);
  });

  it("gives the hook the call as JSON on stdin and never the file contents", async () => {
    const { engine, ran } = setup([guard], () => done());
    await engine.handle("o", tool("c1", "src/a.ts"));
    const stdin = JSON.parse(ran[0]?.stdin ?? "{}");
    expect(stdin).toMatchObject({
      event: "pre-tool",
      tool: { kind: "edit", path: "src/a.ts", bytes: 3 },
    });
    expect(ran[0]?.stdin).not.toContain("new");
    expect(ran[0]?.env["SYPI_HOOK_ID"]).toBe("guard");
  });

  it("reads a JSON decision on exit 0", async () => {
    const { engine } = setup([guard], () => done('{"decision":"deny","message":"not today"}'));
    expect(await engine.handle("o", tool("c1", "src/a.ts"))).toMatchObject({
      status: "refused",
      message: expect.stringContaining("not today"),
    });
  });

  it("does not run a hook without a grant for exactly its command, and says so", async () => {
    const hook = { ...guard, command: ["check", "--strict"] };
    const { engine, ran } = setup([hook], () => done("", 2));
    expect(await engine.handle("o", tool("c1", "src/a.ts"))).toEqual({ status: "unchanged" });
    expect(ran).toHaveLength(0);
    const shown = await engine.command("o", scope(), "");
    expect(shown.text).toContain("1 waiting for a grant");
  });

  it("failure: deny refuses when the hook times out; allow lets the call go", async () => {
    const timed = () => done("", 0, { exit: null, timedOut: true });
    const deny = setup([granted({ ...guard, failure: "deny" })], timed);
    expect(await deny.engine.handle("o", tool("c1", "src/a.ts"))).toMatchObject({
      status: "refused",
      message: expect.stringContaining("timed out"),
    });
    const allow = setup([granted({ ...guard, failure: "allow" })], timed);
    expect(await allow.engine.handle("o", tool("c1", "src/a.ts"))).toEqual({ status: "unchanged" });
  });

  it("answers the same when the host runs the hook again for one call", async () => {
    const { engine, ran } = setup([guard], () => done("", 2));
    const first = await engine.handle("o", tool("c1", "src/a.ts"));
    expect(await engine.handle("o", tool("c1", "src/a.ts"))).toEqual(first);
    expect(ran).toHaveLength(1);
  });

  it("changes nothing when the hooks are switched off", async () => {
    const { engine, ran } = setup([guard], () => done("", 2), { enabled: false });
    expect(await engine.handle("o", tool("c1", "src/a.ts"))).toEqual({ status: "unchanged" });
    expect(ran).toHaveLength(0);
  });
});

describe("limits", () => {
  const hook = granted({ id: "slow", event: "turn-end", command: ["tests"], timeout: 7 });

  it("hands the command its configured timeout", async () => {
    const { engine, ran } = setup([hook], () => done());
    await engine.observe("o", event("run.settled", null));
    expect(ran[0]?.timeoutMs).toBe(7000);
  });

  it("maxOutputBytes cuts what a hook says before it is kept", async () => {
    const say = granted({ id: "ctx", event: "prompt", command: ["ctx"] });
    const small = setup([say], () => done("y".repeat(900)), { maxOutputBytes: 300 });
    await small.engine.handle("o", prompt("m1", "hi"));
    const text = instructions(await small.engine.handle("o", request("r1")))[0] ?? "";
    expect(Buffer.byteLength(text)).toBeLessThan(450);
    const large = setup([say], () => done("y".repeat(900)), { maxOutputBytes: 2000 });
    await large.engine.handle("o", prompt("m1", "hi"));
    expect(
      Buffer.byteLength(instructions(await large.engine.handle("o", request("r1")))[0] ?? ""),
    ).toBeGreaterThan(900);
  });
});

describe("prompt", () => {
  const add = granted({ id: "ctx", event: "prompt", command: ["ctx"] });

  it("adds the hook's output to the next model request, once, and redacted", async () => {
    const { engine } = setup([add], () => done("branch: main\nkey sk-abcdefghijklmnopqrstuvwx"));
    expect(await engine.handle("o", prompt("m1", "hello"))).toEqual({ status: "unchanged" });
    const first = instructions(await engine.handle("o", request("r1", ["base"])));
    expect(first[0]).toBe("base");
    expect(first[1]).toContain("branch: main");
    expect(first[1]).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(await engine.handle("o", request("r2"))).toEqual({ status: "unchanged" });
    // The same request's hook run again gets the same text.
    expect(instructions(await engine.handle("o", request("r1", ["base"])))[1]).toBe(first[1]);
  });

  it("blocks the message on exit 2 and keeps it blocked when asked again", async () => {
    const { engine, ran } = setup([granted({ ...add, id: "gate" })], () => ({
      ...done("", 2),
      stderr: "no secrets",
    }));
    const blocked = await engine.handle("o", prompt("m1", "my key"));
    expect(blocked).toMatchObject({
      status: "refused",
      message: expect.stringContaining("no secrets"),
    });
    expect(await engine.handle("o", prompt("m1", "my key"))).toEqual(blocked);
    expect(ran).toHaveLength(1);
  });

  it("feedback: false keeps the output out of the request", async () => {
    const { engine } = setup([granted({ ...add, feedback: false })], () => done("hidden"));
    await engine.handle("o", prompt("m1", "hi"));
    expect(await engine.handle("o", request("r1"))).toEqual({ status: "unchanged" });
  });

  it("cuts the context to maxContextBytes", async () => {
    const { engine } = setup([add], () => done("x".repeat(500)), {
      maxOutputBytes: 400,
      maxContextBytes: 150,
    });
    await engine.handle("o", prompt("m1", "hi"));
    const text = instructions(await engine.handle("o", request("r1")))[0] ?? "";
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(150);
  });
});

describe("post-tool", () => {
  const lint = granted({
    id: "lint",
    event: "post-tool",
    matcher: ["edit", "write"],
    command: ["lint", "{path}"],
  });

  it("runs on the completed call with its file and feeds a failing exit's output back", async () => {
    const { engine, ran } = setup([lint], () => done("src/a.ts:1 unused variable", 1));
    await engine.handle("o", tool("c1", "src/a.ts"));
    await engine.observe("o", event("tool.completed", "c1"));
    expect(ran[0]?.argv).toEqual(["lint", "src/a.ts"]);
    const added = instructions(await engine.handle("o", request("r1")));
    expect(added[0]).toContain("unused variable");
    expect(added[0]).toContain("after edit src/a.ts");
  });

  it("does not run for a failed call or a call it does not match", async () => {
    const { engine, ran } = setup([lint], () => done("x"));
    await engine.handle("o", tool("c1", "src/a.ts"));
    await engine.observe("o", event("tool.failed", "c1"));
    await engine.observe("o", event("tool.completed", "c9"));
    expect(ran).toHaveLength(0);
  });

  it("the next request waits for the hook, up to settleMs", async () => {
    const { engine } = setup([lint], () => done("late finding"));
    await engine.handle("o", tool("c1", "src/a.ts"));
    const next = engine.handle("o", request("r1"));
    setTimeout(() => void engine.observe("o", event("tool.completed", "c1")), 20);
    expect(instructions(await next)[0]).toContain("late finding");
    const slow = setup([lint], () => done("x"), { settleMs: 0 });
    await slow.engine.handle("o", tool("c1", "src/a.ts"));
    expect(await slow.engine.handle("o", request("r1"))).toEqual({ status: "unchanged" });
  });
});

describe("turn-end", () => {
  const notify = granted({ id: "tests", event: "turn-end", command: ["run-tests"] });

  it("runs when the turn settles and tells the command how it ended", async () => {
    const { engine, ran } = setup([notify], () => done("3 failed"));
    await engine.observe("o", event("run.settled", null));
    expect(JSON.parse(ran[0]?.stdin ?? "{}")).toMatchObject({
      event: "turn-end",
      outcome: "completed",
    });
    // Not sent to the model unless the hook asks for feedback.
    expect(await engine.handle("o", request("r1"))).toEqual({ status: "unchanged" });
  });

  it("feedback: true carries the output into the next request", async () => {
    const { engine } = setup([granted({ ...notify, feedback: true })], () => done("3 failed"));
    await engine.observe("o", event("run.settled", null));
    expect(instructions(await engine.handle("o", request("r1")))[0]).toContain("3 failed");
  });
});

describe("panel state", () => {
  it("lists the last run of each hook", async () => {
    const published: string[] = [];
    const engine = new Engine({
      workspace: "/work",
      settings: async () =>
        settings({
          hooks: [
            granted({ id: "tests", event: "turn-end", command: ["t"] }),
            { id: "off", event: "prompt", command: ["x"], enabled: false },
          ],
        }),
      publish: async (_o, _s, _c, state) => void published.push(JSON.stringify(state.last)),
      run: async () => done("ok", 3),
    });
    await engine.observe("o", event("run.settled", null));
    await engine.command("o", scope(), "");
    expect(published[0]).toContain('"tests":{"status":"issues","at"');
    await engine.command("o", scope(), "reset");
    expect(published[1]).toBe("{}");
  });
});

describe("settings", () => {
  it("refuses what it cannot honour instead of guessing", () => {
    const hook = { id: "a", event: "pre-tool", command: ["x"] };
    expect(() => settings({ hooks: [{ ...hook, timeout: 30 }] })).toThrow(/timeout/u);
    expect(() => settings({ hooks: [{ ...hook, event: "prompt", matcher: ["src"] }] })).toThrow(
      /matcher/u,
    );
    expect(() => settings({ hooks: [{ ...hook, feedback: true }] })).toThrow(/feedback/u);
    expect(() => settings({ hooks: [{ ...hook, command: [] }] })).toThrow(/command/u);
    expect(() => settings({ hooks: [hook, hook] })).toThrow(/unique/u);
    expect(() => settings({ hooks: [{ ...hook, extra: 1 }] })).toThrow(/unknown/u);
    expect(
      settings({ hooks: [{ ...hook, event: "turn-end", timeout: 25 }] }).hooks[0]?.timeoutMs,
    ).toBe(25000);
  });

  it("the grant is for exactly one event, matcher and command", () => {
    const base = { event: "pre-tool" as const, matcher: ["src/**"], command: ["check"] };
    const grant = grantOf(base);
    expect(grantOf({ ...base, command: ["check", "--all"] })).not.toBe(grant);
    expect(grantOf({ ...base, matcher: ["**"] })).not.toBe(grant);
    expect(grantOf({ ...base, event: "post-tool" })).not.toBe(grant);
  });
});

describe("unreadable settings", () => {
  const guard = granted({
    id: "guard",
    event: "pre-tool",
    matcher: ["src/**"],
    command: ["check"],
  });

  it("refuse the call a pre-tool guard would have judged, and tell the agent the other phases did not run", async () => {
    let broken = true;
    const engine = new Engine({
      workspace: "/work",
      settings: async () => {
        if (broken) throw new Error("settings unreadable");
        return settings({ hooks: [guard] });
      },
      publish: async () => {},
      run: async () => done(),
    });
    expect(await engine.handle("o", tool("c1", "src/a.ts"))).toMatchObject({
      status: "refused",
      message: expect.stringContaining("settings unreadable"),
    });
    expect(await engine.handle("o", prompt("m1", "hello"))).toEqual({ status: "unchanged" });
    expect(instructions(await engine.handle("o", request("r1")))[0]).toContain(
      "Shell hooks did not run: settings unreadable",
    );
    broken = false;
    expect(await engine.handle("o", tool("c2", "src/a.ts"))).toEqual({ status: "unchanged" });
  });
});
