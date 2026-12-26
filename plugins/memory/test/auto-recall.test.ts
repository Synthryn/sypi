import { expect, it } from "vitest";
import { fakeHost, scope, seed, type FakeHost } from "./fake-host.ts";

const message = (text: string) => ({
  phase: "message.before_request",
  scope: scope(),
  run: { kind: "root" },
  messages: [{ id: "m1", role: "user", text }],
});
const request = (instructions: string[] = []) => ({
  phase: "model.before_request",
  scope: scope(),
  run: { kind: "root" },
  requestId: "q1",
  instructions,
});
const published = (host: FakeHost) =>
  host.effects.filter((effect) => effect.kind === "presentation.publish");
const added = async (host: FakeHost) =>
  (
    (await host.hook(request())) as {
      status: "replaced";
      value: { instructions: readonly string[] };
    }
  ).value.instructions.join("\n");

it("is off until the setting is on, then adds the best matches to the request", async () => {
  const host = fakeHost();
  await seed(host);
  await host.hook(message("Which port does the database listen on?"));
  expect(await host.hook(request(["Be brief."]))).toEqual({ status: "unchanged" });

  host.config.value = { autoRecall: true };
  const outcome = await host.hook(request(["Be brief."]));
  expect(outcome).toMatchObject({ status: "replaced" });
  const instructions = (
    outcome as { status: "replaced"; value: { instructions: readonly string[] } }
  ).value.instructions;
  expect(instructions[0]).toBe("Be brief.");
  expect(instructions).toHaveLength(2);
  expect(instructions[1]).toContain("[db-port]");
  expect(instructions[1]).toContain("5432");
  expect(instructions[1]).not.toContain("tabs");
});

it("shows a context chip once per run saying how many memories and tokens were added", async () => {
  const host = fakeHost({ config: { autoRecall: true } });
  await seed(host);
  await host.hook(message("Which port does the database listen on?"));
  for (const round of [1, 2]) {
    await host.hook(request());
    await host.observe("model.requested");
    expect(published(host), `round ${round}`).toHaveLength(1);
  }
  expect(JSON.stringify(published(host)[0])).toMatch(/● Recalled 1 memory \(~\d+ tokens\)/u);
});

it("a request with nothing added shows no chip", async () => {
  const host = fakeHost({ config: { autoRecall: true } });
  await seed(host);
  await host.hook(message("Tell me a joke about penguins"));
  await host.hook(request());
  await host.observe("model.requested");
  expect(published(host)).toHaveLength(0);
});

it("the request hooks ask the host for no effect, since it admits them none", async () => {
  const host = fakeHost({ config: { autoRecall: true } });
  await seed(host);
  const before = host.effects.length;
  await host.hook(message("Which port does the database listen on?"));
  await host.hook(request());
  expect(host.effects).toHaveLength(before);
});

it("after a restart the observers read the store, so the next request still gets its memories", async () => {
  const first = fakeHost();
  await seed(first);
  const restarted = fakeHost({ config: { autoRecall: true }, state: first.state });
  await restarted.hook(message("Which port does the database listen on?"));
  expect(await restarted.hook(request())).toEqual({ status: "unchanged" });
  await restarted.observe("session.opened");
  expect(await added(restarted)).toContain("[db-port]");
});

it("a memory changed through the tools is what the next request is ranked against", async () => {
  const host = fakeHost({ config: { autoRecall: true } });
  await seed(host);
  await host.hook(message("Which port does the database listen on?"));
  expect(await added(host)).toContain("5432");
  await host.save("db-port", "The database listens on port 6543 now");
  expect(await added(host)).toContain("6543");
  await host.call("memory.delete", { id: "db-port" });
  expect(await host.hook(request())).toEqual({ status: "unchanged" });
});

it("injected memories stay inside the token budget and the top-k, both settings", async () => {
  const long = "style ".repeat(120);
  const host = fakeHost({ config: { autoRecall: true, recallTokenBudget: 100, recallTopK: 8 } });
  for (const id of ["a", "b", "c", "d"]) await host.save(`style-${id}`, `${id} ${long}`);
  await host.hook(message("style guide"));
  const tight = await added(host);
  expect(Buffer.byteLength(tight)).toBeLessThanOrEqual(100 * 4);
  expect(tight).toContain("[style-");

  host.config.value = { autoRecall: true, recallTokenBudget: 1800, recallTopK: 2 };
  expect((await added(host)).match(/- \[style-/gu)).toHaveLength(2);
  host.config.value = { autoRecall: true, recallTokenBudget: 1800, recallTopK: 4 };
  expect((await added(host)).match(/- \[style-/gu)).toHaveLength(4);
});

it("leaves the request alone when nothing matches enough, or the user has said nothing", async () => {
  const host = fakeHost({ config: { autoRecall: true } });
  await seed(host);
  expect(await host.hook(request())).toEqual({ status: "unchanged" });
  await host.hook(message("Tell me a joke about penguins"));
  expect(await host.hook(request())).toEqual({ status: "unchanged" });
  // Matching one word of a long message is below the coverage setting.
  await host.hook(message("please explain how the database upgrade strategy compares overall"));
  expect(await host.hook(request())).toEqual({ status: "unchanged" });
  host.config.value = { autoRecall: true, recallMinCoverage: 0 };
  expect(await host.hook(request())).toMatchObject({ status: "replaced" });
});

it("ranks against as many of the latest messages as recallContextMessages says, cut to recallQueryChars", async () => {
  const host = fakeHost({ config: { autoRecall: true, recallMinCoverage: 0 } });
  await seed(host);
  const history = (...texts: string[]) => ({
    ...message(""),
    messages: texts.map((text, index) => ({ id: `m${index}`, role: "user", text })),
  });
  await host.hook(history("Which port does the database listen on?", "Thanks, and the weather?"));
  expect(await host.hook(request())).toEqual({ status: "unchanged" });
  host.config.value = { autoRecall: true, recallMinCoverage: 0, recallContextMessages: 2 };
  expect(await added(host)).toContain("[db-port]");
  host.config.value = {
    autoRecall: true,
    recallMinCoverage: 0,
    recallContextMessages: 2,
    recallQueryChars: 100,
  };
  await host.hook(history(`${"filler ".repeat(30)}database port`, "weather"));
  expect(await host.hook(request())).toEqual({ status: "unchanged" });
});

it("invalid package settings never fail the request", async () => {
  const host = fakeHost({ config: { autoRecall: true } });
  await seed(host);
  await host.hook(message("database port"));
  host.config.value = { autoRecall: "yes" };
  expect(await host.hook(request())).toEqual({ status: "unchanged" });
});

it("a run of the package's own child gets no recalled memories and does not become the user's query", async () => {
  const host = fakeHost({ config: { autoRecall: true }, reflection: "Summary." });
  await seed(host);
  await host.hook(message("Which port does the database listen on?"));
  // The reflection's own run (another run of the same session) asks about the saved style notes.
  await host.call("memory-reflect", { arguments: { text: "style" } });
  const task = host.children[0] ?? "";
  const reflection = scope("session", "reflection-run");
  const run = {
    kind: "child",
    rootSessionId: "session",
    owner: { origin: "local:sypi-memory", packageId: "memory", contributionId: "reflect" },
  };
  await host.hook({
    phase: "message.before_request",
    scope: reflection,
    run,
    messages: [{ id: "r1", role: "user", text: task }],
  });
  expect(
    await host.hook({
      phase: "model.before_request",
      scope: reflection,
      run,
      requestId: "r-q1",
      instructions: [],
    }),
  ).toEqual({ status: "unchanged" });
  // The user's own next request is still ranked against what the user said.
  expect(await added(host)).toContain("5432");
});

it("what a child run asks never replaces the user's query, and another package's child still gets recall", async () => {
  const host = fakeHost({ config: { autoRecall: true } });
  await seed(host);
  await host.hook(message("Which port does the database listen on?"));
  const other = {
    kind: "child",
    rootSessionId: "session",
    owner: { origin: "local:subagents", packageId: "subagents", contributionId: "scout" },
  };
  const child = scope("session", "child-run");
  await host.hook({
    phase: "message.before_request",
    scope: child,
    run: other,
    messages: [{ id: "c1", role: "user", text: "style notes please" }],
  });
  // Another package's child is not this package's own, so it still gets what the user asked about.
  const recalled = await host.hook({
    phase: "model.before_request",
    scope: child,
    run: other,
    requestId: "c-q1",
    instructions: [],
  });
  expect(JSON.stringify(recalled)).toContain("5432");
});
