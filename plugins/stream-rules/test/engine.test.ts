import { expect, it } from "vitest";
import type { PluginHookTool, PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import { Engine, type SessionState } from "../src/engine.ts";
import { settings, type Settings } from "../src/rules.ts";

const SECRET = "sk-abcdefghijklmnopqrstuv";
const scopeAt = (operationId: string, configRevision: string) =>
  ({
    sessionId: "session",
    runId: "run",
    runtimeId: "r",
    historyId: "h",
    profileId: "p",
    configRevision,
    generation: "g",
    operationId,
  }) as PluginHostScope;

/** What the fast model says to a judge question; a function may throw to model a timeout. */
type Judge = (question: string) => string;

function fixture(initial: Record<string, unknown> | null, judge: Judge = () => "NO") {
  let config: Settings = settings(initial);
  let revision = "c1";
  const shown: { status: string; state: SessionState }[] = [];
  const engine = new Engine({
    settings: async () => config,
    ask: async (_occ, text) => judge(text),
    publish: async (_occ, _scope, _config, state, status) => {
      shown.push({ status, state: structuredClone(state) });
    },
    workspace: "/w",
  });
  const handle = (input: PluginTransformInput) => engine.handle("occ", input);
  const messages = (requestId: string, ...lines: ["user" | "assistant", string][]) =>
    handle({
      phase: "message.before_request",
      scope: scopeAt(requestId, revision),
      run: { kind: "root" },
      messages: lines.map(([role, text], index) => ({ id: String(index), role, text })),
    });
  const model = (requestId: string, instructions = ["base"]) =>
    handle({
      phase: "model.before_request",
      scope: scopeAt(requestId, revision),
      run: { kind: "root" },
      requestId,
      instructions,
    });
  const tool = (call: PluginHookTool) =>
    handle({
      phase: "tool.before_effect",
      scope: scopeAt(call.callId, revision),
      run: { kind: "root" },
      batchId: "b",
      tool: call,
    });
  /** What `/rules` shows right now. */
  const panel = async (said = "") => {
    await engine.command("occ", scopeAt("cmd", revision), said);
    return shown.at(-1) as (typeof shown)[number];
  };
  return {
    engine,
    messages,
    model,
    tool,
    panel,
    /** A new settings revision, as after the user edited the package settings. */
    reconfigure(next: Record<string, unknown> | null) {
      config = settings(next);
      revision = `${revision}x`;
    },
  };
}
const instructionsOf = (outcome: {
  status: string;
  value?: { readonly instructions: readonly string[] };
}) => ("value" in outcome ? (outcome.value?.instructions ?? []) : []);
const push = (...argv: string[]): PluginHookTool => ({
  kind: "command",
  callId: `c-${argv.join("-")}`,
  executable: "git",
  argv,
  cwd: "/w",
  why: "",
});
const write = (path: string, callId = path): PluginHookTool => ({
  kind: "write",
  callId,
  path,
  mode: "create",
  expectedRevision: null,
  content: "x",
});

it("remind: a reply that matches adds the rule's message to the instructions of the next request, once", async () => {
  const f = fixture(null);
  const talk: ["assistant", string] = ["assistant", "Fixed it. TODO: handle the empty case."];
  expect(await f.messages("q1", ["user", "go"], talk)).toEqual({ status: "unchanged" });
  expect(instructionsOf(await f.model("q2"))).toEqual([
    "base",
    'Rule "todo-mentioned": Your last reply mentions a TODO. Record it in the todo list so it is not forgotten.',
  ]);
  // The hook may run again for the same request; it hands over the same text, and later requests none.
  expect(instructionsOf(await f.model("q2"))).toHaveLength(2);
  expect(await f.model("q3")).toEqual({ status: "unchanged" });
  // The same reply in the history of a later request is not judged again.
  await f.messages("q3", ["user", "go"], talk, ["user", "more"]);
  expect(await f.model("q4")).toEqual({ status: "unchanged" });
  expect((await f.panel()).state.hits).toEqual({ "todo-mentioned": 1 });
});

const todo = (n: number): ["assistant", string] => ["assistant", `Reply ${n}: TODO fix`];

it("repeatMode once and repeatGap limit how often a rule acts in a session", async () => {
  const hits = async (setting: Record<string, unknown>) => {
    const f = fixture(setting);
    await f.messages("q1", ["user", "a"], todo(1));
    await f.messages("q2", ["user", "a"], todo(1), ["user", "b"], todo(2));
    await f.messages("q3", ["user", "a"], todo(1), ["user", "b"], todo(2), ["user", "c"], todo(3));
    await f.messages(
      "q4",
      ...(["a", "b", "c", "d"].flatMap((word, index) => [
        ["user", word],
        ["assistant", `Reply ${index + 1}: TODO fix`],
      ]) as ["user" | "assistant", string][]),
      ["user", "e"],
      ["assistant", "Reply 5: TODO fix"],
    );
    return (await f.panel()).state.hits["todo-mentioned"];
  };
  expect(await hits({})).toBe(5);
  expect(await hits({ repeatMode: "once" })).toBe(1);
  expect(await hits({ repeatGap: 2 })).toBe(3);
});

it("a held call stays held for a repeated run of its hook even when once mode is spent", async () => {
  const f = fixture({
    repeatMode: "once",
    rules: [
      { id: "outside-src", watch: "tool", action: "hold", tools: ["write"], outside: ["src/**"] },
    ],
  });
  await f.messages("q1", ["user", "go"]);
  expect(await f.tool(write("/w/a.md", "c1"))).toMatchObject({ status: "refused" });
  expect(await f.tool(write("/w/a.md", "c1"))).toMatchObject({ status: "refused" });
  expect(await f.tool(write("/w/b.md", "c2"))).toEqual({ status: "unchanged" });
});

it("stop: a reply with a secret-like string refuses the request with a reason, and stays refused for it", async () => {
  const f = fixture(null);
  const talk: ["assistant", string] = ["assistant", `Use ${SECRET} to log in`];
  const stopped = await f.messages("q1", ["user", "go"], talk);
  expect(stopped).toMatchObject({ status: "refused", reason: "policy" });
  expect(stopped).toHaveProperty("message", expect.stringContaining("looks like a secret"));
  expect(await f.messages("q1", ["user", "go"], talk)).toEqual(stopped);
  // The user continues: the same reply is not stopped again.
  expect(await f.messages("q2", ["user", "go"], talk, ["user", "ok"])).toEqual({
    status: "unchanged",
  });
  const shown = await f.panel();
  expect(shown.state.hits).toEqual({ "secret-in-output": 1 });
  expect(shown.state.stopped).toContain("A reply contains what looks like a secret");
  expect(JSON.stringify(shown)).not.toContain(SECRET);
});

it("hold: an edit outside src/ is refused and the model told to ask; the user's answer lifts it", async () => {
  const f = fixture({
    rules: [
      {
        id: "outside-src",
        watch: "tool",
        action: "hold",
        tools: ["write", "edit"],
        outside: ["src/**"],
        message: "Edits outside src/ need the user's say-so.",
      },
    ],
  });
  await f.messages("q1", ["user", "change the readme"]);
  expect(await f.tool(write("/w/src/a.ts"))).toEqual({ status: "unchanged" });
  expect(await f.tool(write("/w/README.md", "c1"))).toEqual({
    status: "refused",
    reason: "policy",
  });
  // Without an answer the retry is held again, and counted once.
  expect(await f.tool(write("/w/README.md", "c1"))).toMatchObject({ status: "refused" });
  const told = instructionsOf(await f.model("q2"));
  expect(told[1]).toContain("outside-src");
  expect(told[1]).toContain("write README.md");
  expect(told[1]).toContain("Ask the user");
  await f.messages("q3", ["user", "change the readme"], ["assistant", "May I?"], ["user", "yes"]);
  expect(await f.tool(write("/w/README.md", "c2"))).toEqual({ status: "unchanged" });
  expect((await f.panel()).state.hits).toEqual({ "outside-src": 1 });
});

it("stop on a call: the call is refused and the next request does not go out", async () => {
  const f = fixture({
    rules: [
      {
        id: "no-force",
        watch: "tool",
        action: "stop",
        tools: ["command"],
        pattern: "push .*--force",
        message: "Force-pushing is not allowed.",
      },
    ],
  });
  expect(await f.tool(push("status"))).toEqual({ status: "unchanged" });
  expect(await f.tool(push("push", "--force"))).toMatchObject({ status: "refused" });
  expect(await f.messages("q2", ["user", "push it"])).toMatchObject({ status: "refused" });
  expect((await f.panel()).state.stopped).toContain("Force-pushing is not allowed.");
  expect(await f.messages("q3", ["user", "push it"], ["user", "never mind"])).toEqual({
    status: "unchanged",
  });
  expect((await f.panel()).state.hits).toEqual({ "no-force": 1 });
});

it("remind on a call lets it run and tells the model on the next request", async () => {
  const f = fixture({
    rules: [{ id: "lock", watch: "tool", action: "remind", tools: ["write"], paths: ["*.lock"] }],
  });
  expect(await f.tool(write("yarn.lock"))).toEqual({ status: "unchanged" });
  expect(instructionsOf(await f.model("q2"))[1]).toContain(
    'The call "write yarn.lock" matched rule "lock"',
  );
  expect(await f.tool(write("a.ts"))).toEqual({ status: "unchanged" });
  expect(await f.model("q3")).toEqual({ status: "unchanged" });
});

it("changing a setting changes what happens", async () => {
  const f = fixture(null);
  await f.messages("q1", ["user", "go"], ["assistant", "TODO later"]);
  expect(instructionsOf(await f.model("q2"))[1]).toContain("todo-mentioned");

  f.reconfigure({ enabled: false });
  await f.messages("q3", ["user", "go"], ["assistant", "another TODO"]);
  expect(await f.model("q4")).toEqual({ status: "unchanged" });

  f.reconfigure({
    maxReminderBytes: 100,
    rules: [
      { id: "long", watch: "text", action: "remind", pattern: "later", message: "x".repeat(300) },
    ],
  });
  await f.messages("q5", ["user", "go"], ["assistant", "Later, maybe"]);
  expect(Buffer.byteLength(instructionsOf(await f.model("q6"))[1] ?? "")).toBe(100);
  // ignoreCase is a setting too.
  f.reconfigure({
    rules: [{ id: "exact", watch: "text", action: "remind", pattern: "later", ignoreCase: false }],
  });
  await f.messages("q7", ["user", "go"], ["assistant", "Later again"]);
  expect(await f.model("q8")).toEqual({ status: "unchanged" });
});

it("/rules shows counts, clears them, and reports invalid settings without breaking requests", async () => {
  const f = fixture(null);
  await f.messages("q1", ["user", "go"], ["assistant", "TODO one"]);
  expect((await f.panel()).status).toBe("● Watching 2 rules · 1 hit this session");
  expect((await f.panel("reset")).state.hits).toEqual({});
  expect((await f.panel("bogus")).status).toContain("/rules reset");

  const shown: string[] = [];
  const broken = new Engine({
    settings: async () => settings({ rules: [{ id: "x" }] }),
    ask: async () => "NO",
    publish: async (_occ, _scope, _config, _state, status) => {
      shown.push(status);
    },
    workspace: undefined,
  });
  expect((await broken.command("occ", scopeAt("cmd", "c1"), "")).text).toContain(
    "✗ Invalid stream-rules settings",
  );
  expect(shown[0]).toContain("✗ Invalid stream-rules settings");
  expect(
    await broken.handle("occ", {
      phase: "message.before_request",
      scope: scopeAt("q", "c1"),
      run: { kind: "root" },
      messages: [{ id: "0", role: "assistant", text: SECRET }],
    }),
  ).toEqual({ status: "unchanged" });
});

it("unreadable settings hold a tool call and queue a notice for the next request; readable ones let it through", async () => {
  let broken = true;
  const engine = new Engine({
    ask: async () => "NO",
    settings: async () => {
      if (broken) throw new Error("settings unreadable");
      return settings(null);
    },
    publish: async () => {},
    workspace: "/w",
  });
  const input = (phase: "tool.before_effect" | "model.before_request", id: string) =>
    phase === "tool.before_effect"
      ? ({
          phase,
          scope: scopeAt(id, "c1"),
          run: { kind: "root" },
          batchId: "b",
          tool: write("/w/src/a.ts", id),
        } as PluginTransformInput)
      : ({
          phase,
          scope: scopeAt(id, "c1"),
          run: { kind: "root" },
          requestId: id,
          instructions: ["base"],
        } as PluginTransformInput);
  expect(await engine.handle("occ", input("tool.before_effect", "c1"))).toMatchObject({
    status: "refused",
    reason: "policy",
    message: expect.stringContaining("settings unreadable"),
  });
  expect(
    instructionsOf((await engine.handle("occ", input("model.before_request", "q1"))) as never),
  ).toEqual(["base", "Stream rules did not run: settings unreadable"]);
  broken = false;
  expect(await engine.handle("occ", input("tool.before_effect", "c2"))).toEqual({
    status: "unchanged",
  });
});

const judged = (extra: Record<string, unknown> = {}, setting: Record<string, unknown> = {}) => ({
  rules: [
    {
      id: "risky-edit",
      watch: "tool",
      action: "hold",
      tools: ["write"],
      judge: "Does this write change database migrations?",
      message: "Migrations need review.",
      ...extra,
    },
  ],
  ...setting,
});

it("judge: a yes refuses the call with the rule's words and the suggested tool, a no lets it run", async () => {
  const asked: string[] = [];
  const yes = fixture(judged({ suggestTool: "propose_migration" }), (question) => {
    asked.push(question);
    return "Yes, it does.";
  });
  const refused = await yes.tool(write("db/migrate/1.sql"));
  expect(refused).toMatchObject({ status: "refused", reason: "policy" });
  expect((refused as { message?: string }).message).toBe(
    "Migrations need review. Use propose_migration instead.",
  );
  expect(asked[0]).toContain("Does this write change database migrations?");
  expect(asked[0]).toContain("write db/migrate/1.sql");
  // The same call's hook running again keeps its answer without asking again.
  await yes.tool(write("db/migrate/1.sql"));
  expect(asked).toHaveLength(1);

  const no = fixture(judged(), () => "NO");
  expect(await no.tool(write("db/migrate/1.sql"))).toEqual({ status: "unchanged" });
  expect((await no.panel()).state.hits).toEqual({});
});

it("judge: when the model cannot answer, the rule acts as written and says so", async () => {
  const slow = fixture(judged(), () => {
    throw new Error("timed out");
  });
  const outcome = await slow.tool(write("a.sql"));
  expect(outcome).toMatchObject({ status: "refused" });
  expect((outcome as { message?: string }).message).toContain("the judge did not answer");
  // A reply that is neither yes nor no is the same as no answer.
  const vague = fixture(judged(), () => "maybe");
  expect(await vague.tool(write("a.sql"))).toMatchObject({ status: "refused" });
});

it("judge: switched off, or on a rule without one, no question is asked", async () => {
  let asked = 0;
  const count = () => {
    asked += 1;
    return "NO";
  };
  const off = fixture(judged({}, { judgeEnabled: false }), count);
  expect(await off.tool(write("a.sql"))).toMatchObject({ status: "refused" });
  const plain = fixture(judged({ judge: undefined }), count);
  expect(await plain.tool(write("a.sql"))).toMatchObject({ status: "refused" });
  expect(asked).toBe(0);
});

it("judge settings: judge belongs to tool rules and judgeSeconds stays within the hook's deadline", () => {
  expect(() =>
    settings({
      rules: [{ id: "t", watch: "text", action: "remind", pattern: "x", judge: "Is it bad?" }],
    }),
  ).toThrow(/tool rules/u);
  expect(() => settings({ judgeSeconds: 5 })).toThrow(/1 to 4/u);
  expect(settings({ judgeSeconds: 4 }).judgeSeconds).toBe(4);
});

const watchInput = (
  source: "text" | "tool-input",
  text: string,
  offset = text.length,
): Parameters<Engine["watch"]>[1] => ({
  phase: "stream.watch",
  scope: scopeAt("req", "c1"),
  requestId: "req",
  source,
  text,
  offset,
});

it("abort: acts on a reply or call while it streams, honours paths, and is off without a rule", async () => {
  const quiet = fixture(null);
  expect(await quiet.engine.watch("occ", watchInput("text", "TODO later FORBIDDEN"))).toEqual({
    decision: "allow",
  });

  const f = fixture({
    interruptMode: "always",
    rules: [
      {
        id: "words",
        watch: "text",
        action: "abort",
        pattern: "FORBIDDEN",
        message: "Say it differently.",
      },
      {
        id: "env",
        watch: "tool",
        action: "abort",
        paths: ["src/**"],
        pattern: "SECRET",
        message: "No secrets.",
      },
    ],
  });
  expect(await f.engine.watch("occ", watchInput("text", "a FORBIDDEN word"))).toMatchObject({
    decision: "abort",
    instruction: "Say it differently.",
  });
  expect(await f.engine.watch("occ", watchInput("text", "a fine word"))).toEqual({
    decision: "allow",
  });
  // The path rule waits for the call to name its path, and ignores other folders.
  expect(await f.engine.watch("occ", watchInput("tool-input", '{"content":"SECRET'))).toEqual({
    decision: "allow",
  });
  expect(
    await f.engine.watch("occ", watchInput("tool-input", '{"path":"docs/a.md","content":"SECRET')),
  ).toEqual({ decision: "allow" });
  expect(
    await f.engine.watch(
      "occ",
      watchInput("tool-input", '{"path":"/w/src/a.ts","content":"SECRET'),
    ),
  ).toMatchObject({ decision: "abort", instruction: "No secrets." });
  // An abort rule is not a request-time rule: the finished reply does not trigger it again.
  expect(await f.messages("q1", ["user", "go"], ["assistant", "a FORBIDDEN word"])).toEqual({
    status: "unchanged",
  });
  expect((await f.panel()).state.hits).toEqual({ words: 1, env: 1 });
});

it("disabledRules turns a shipped rule off and builtinRules false drops the shipped set", async () => {
  const off = fixture({ disabledRules: ["todo-mentioned"] });
  expect(await off.messages("q1", ["user", "go"], ["assistant", "TODO later"])).toEqual({
    status: "unchanged",
  });
  const none = fixture({ builtinRules: false });
  expect(await none.messages("q1", ["user", "go"], ["assistant", "TODO later"])).toEqual({
    status: "unchanged",
  });
  expect(() => settings({ disabledRules: [3] })).toThrow("disabledRules");
});

it("interruptMode limits abort rules to the chosen stream; tool-calls is the default", async () => {
  const rules = [
    { id: "words", watch: "text", action: "abort", pattern: "FORBIDDEN", message: "No." },
    { id: "env", watch: "tool", action: "abort", pattern: "SECRET", message: "No secrets." },
  ];
  const decide = async (mode: string | undefined) => {
    const f = fixture({ rules, ...(mode === undefined ? {} : { interruptMode: mode }) });
    return [
      (await f.engine.watch("occ", watchInput("text", "FORBIDDEN"))).decision,
      (await f.engine.watch("occ", watchInput("tool-input", '{"content":"SECRET'))).decision,
    ];
  };
  expect(await decide(undefined)).toEqual(["allow", "abort"]);
  expect(await decide("text")).toEqual(["abort", "allow"]);
  expect(await decide("never")).toEqual(["allow", "allow"]);
  expect(await decide("always")).toEqual(["abort", "abort"]);
});

it("forgets a session's hits once it has ended", async () => {
  const f = fixture({
    rules: [{ id: "no-todo", watch: "text", pattern: "TODO", action: "remind" }],
  });
  await f.messages("r1", ["assistant", "TODO later"]);
  expect((await f.panel()).state.hits).toEqual({ "no-todo": 1 });
  f.engine.end("session");
  expect((await f.panel()).state.hits).toEqual({});
});
