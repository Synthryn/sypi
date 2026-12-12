import type { PluginHostJson } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { afterEach, describe, expect, it } from "vitest";
import {
  configureRunTools,
  RunTools,
  type ActivitySink,
} from "../../../../packages/runtime/src/agent/run-tools.ts";
import { executeFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import { continueBeforeSettle } from "../../../../packages/runtime/src/agent/settle.ts";
import {
  ALLOWANCE_MAX_TURNS,
  armContinuationAllowance,
  beginContinuationRequest,
  debitContinuationAllowance,
  parseContinuationRequest,
  revokeContinuationAllowance,
} from "../../../../packages/runtime/src/plugins/continuation-allowance.ts";
import type { OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { TodoStore } from "../../../../packages/runtime/src/tools/todo.ts";
import {
  consultSettleControllers,
  hasSettleControllers,
} from "../../../../packages/runtime/src/plugins/request-transforms.ts";
import { fixture } from "./request-transforms.fixture.ts";

const scope = {
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  clientId: "client",
  submissionId: "submission",
};
const read = { kind: "read" as const, callId: "call", path: "a.txt" };

const refuse = (message: string | undefined) => () => ({
  status: "refused",
  reason: "policy",
  ...(message === undefined ? {} : { message }),
});

/** A journal handle only for the registry that keys run tools by it; these calls never reach storage. */
function tools() {
  const journal = {} as OpenJournal;
  const runTools = new RunTools({ todos: new TodoStore("/private/tmp/sypi-request-hooks-todos") });
  configureRunTools(journal, runTools);
  const events: Parameters<ActivitySink>[0][] = [];
  const completions: unknown[] = [];
  runTools.bind(
    scope,
    (event) => events.push(event),
    (done) => completions.push(done),
  );
  return { journal, runTools, events, completions };
}

it("a call a hook refused leaves a card naming the package and its words, and is reported as denied having touched nothing", async () => {
  for (const [handle, said] of [
    [refuse("README.md is frozen\n  by policy"), "README.md is frozen by policy"],
    [refuse(undefined), "it refused this call."],
    [
      () => {
        throw new Error("crashed");
      },
      "its hook failed, so the call was not run.",
    ],
  ] as const) {
    const run = tools();
    const blocked = fixture([{ id: "frozen", phase: "tool.before_effect", handle }]);
    await executeFileToolBatch(
      blocked.admitted,
      [read],
      undefined,
      undefined,
      undefined,
      run.journal,
    );
    expect(run.runTools.refusedCalls("submission")).toEqual([
      // 2ec153ce2: the refusal keeps the tool the model called.
      { callId: "call", packageId: "frozen", tool: "read", what: "Read a.txt", message: said },
    ]);
    expect(run.events.at(-1)).toMatchObject({ kind: "tool.finished", outcome: "denied" });
    expect(run.completions).toEqual([
      expect.objectContaining({ callId: "call", outcome: "denied", files: 0, lines: 0 }),
    ]);
    expect(blocked.reads).toEqual([]);
  }
});

it("a read that ran is reported as completed even though the journal has no record of it", async () => {
  const run = tools();
  const allowing = fixture([
    { id: "noop", phase: "tool.before_effect", handle: () => ({ status: "unchanged" }) },
  ]);
  await executeFileToolBatch(
    allowing.admitted,
    [read],
    undefined,
    undefined,
    undefined,
    run.journal,
  );
  expect(run.completions).toEqual([
    expect.objectContaining({
      callId: "call",
      kind: "read",
      outcome: "completed",
      journaled: false,
    }),
  ]);
  expect(run.runTools.refusedCalls("submission")).toEqual([]);
});

const settle = (decision: unknown) => ({
  id: "guard",
  phase: "run.before_settle",
  displayName: "Guard",
  handle: () => decision,
});

it("a settle controller may keep the turn going with its words; failure or settle lets it end", async () => {
  const plain = fixture([]);
  expect(hasSettleControllers(plain.admitted)).toBe(false);
  expect(await consultSettleControllers(plain.admitted, "request", 0)).toEqual({
    skipped: [],
  });

  const wants = fixture([
    settle({ decision: "continue", instruction: "Fix the tests", reason: " tests\nfailed " }),
  ]);
  expect(hasSettleControllers(wants.admitted)).toBe(true);
  expect(await consultSettleControllers(wants.admitted, "request", 0)).toEqual({
    next: {
      instruction: "Fix the tests",
      reason: "tests failed",
      source: "Guard",
      origin: "origin",
      packageId: "guard",
    },
    skipped: [],
  });
  // Without a reason the instruction explains itself.
  const terse = fixture([settle({ decision: "continue", instruction: "Run lint" })]);
  expect(await consultSettleControllers(terse.admitted, "request", 0)).toMatchObject({
    next: { reason: "Run lint" },
  });
  for (const answer of [{ decision: "settle" }, { decision: "continue" }, "junk"]) {
    const quiet = fixture([settle(answer)]);
    expect((await consultSettleControllers(quiet.admitted, "request", 0)).next).toBeUndefined();
  }
  const broken = fixture([
    {
      ...settle(undefined),
      handle: () => {
        throw new Error("plugin crashed");
      },
    },
  ]);
  // It ends the turn, but not silently.
  expect(await consultSettleControllers(broken.admitted, "request", 0)).toEqual({
    skipped: [{ source: "Guard", why: "it did not answer in time or failed" }],
  });
});

it("a controller is not asked until observers have heard the turn; one that never finishes is reported", async () => {
  let release!: () => void;
  const busy = new Promise<boolean>((resolve) => (release = () => resolve(true)));
  const waits: number[] = [];
  const events = {
    idle: (ms: number) => {
      waits.push(ms);
      return busy;
    },
  };
  const guard = fixture([settle({ decision: "continue", instruction: "More" })], undefined, events);
  const asked = consultSettleControllers(guard.admitted, "r", 0);
  await Promise.resolve();
  expect(guard.invoked).toEqual([]);
  release();
  expect((await asked).next?.instruction).toBe("More");
  expect(waits).toEqual([3000]);
  const stuck = fixture([settle({ decision: "continue", instruction: "More" })], undefined, {
    idle: async () => false,
  });
  expect(await consultSettleControllers(stuck.admitted, "r", 0)).toEqual({
    skipped: [{ source: "Guard", why: "it was still processing earlier events" }],
  });
  expect(stuck.invoked).toEqual([]);
});

it("controllers are asked in captured order and a child run is never kept going", async () => {
  const seen: Record<string, unknown>[] = [];
  const first = { ...settle({ decision: "settle" }), id: "first" };
  const second = {
    ...settle({ decision: "continue", instruction: "More" }),
    id: "second",
    handle: (input: Record<string, unknown>) => {
      seen.push(input);
      return { decision: "continue", instruction: "More" };
    },
  };
  const ordered = fixture([first, second]);
  await consultSettleControllers(ordered.admitted, "request-7", 2);
  expect(ordered.invoked).toEqual(["first", "second"]);
  expect(seen[0]).toMatchObject({
    phase: "run.before_settle",
    cause: { kind: "provider-complete", requestId: "request-7" },
    depth: 2,
    ordinal: 1,
    attended: true,
    openTodos: [],
  });
  const child = fixture([second], { origin: "o", packageId: "p", contributionId: "c" });
  expect(hasSettleControllers(child.admitted)).toBe(false);
});

/** A journal that keeps what the turn appends to the conversation; nothing else is touched. */
function conversation() {
  const records: { recordId: string; kind: string; content: { text: string } }[] = [];
  const journal = {
    conversation: {
      appendRecord: async (record: (typeof records)[number]) => records.push(record),
    },
  } as unknown as OpenJournal;
  const runTools = new RunTools({ todos: new TodoStore("/private/tmp/sypi-request-hooks-todos") });
  configureRunTools(journal, runTools);
  const marked: unknown[] = [];
  runTools.onContinued = (continuation) => marked.push(continuation);
  return { journal, records, marked };
}

const always = settle({ decision: "continue", instruction: "Tests still fail", reason: "red" });

it("a plugin keeps a turn going as a user message and a marker, up to the profile's limit", async () => {
  const run = conversation();
  const guard = fixture([always]);
  const ask = () =>
    continueBeforeSettle({ admitted: guard.admitted, journal: run.journal, requestId: "r" });
  expect([await ask(), await ask(), await ask(), await ask()]).toEqual([true, true, true, false]);
  expect(run.records.map(({ recordId, kind }) => [recordId, kind])).toEqual([
    ["continuation-1", "user-message"],
    ["continuation-2", "user-message"],
    ["continuation-3", "user-message"],
  ]);
  expect(run.records[0]?.content.text).toBe(
    "[Guard asked you to continue before you finish]\nTests still fail",
  );
  expect(run.marked).toMatchObject([
    { ordinal: 1, source: "Guard", reason: "red", profileId: "profile" },
    { ordinal: 2 },
    { ordinal: 3 },
  ]);
  // Each admission has its own count.
  const next = fixture([always]);
  expect(
    await continueBeforeSettle({ admitted: next.admitted, journal: run.journal, requestId: "r" }),
  ).toBe(true);
});

describe("a continuation allowance the person allowed after the host asked", () => {
  const grantee = { origin: "origin", id: "guard" };
  /** What the host does after an Allow: parse the request, then arm it on a clean session. */
  const grant = (turns: PluginHostJson, tokens: PluginHostJson = 1_000_000, from = grantee) => {
    revokeContinuationAllowance(scope.identity);
    const request = parseContinuationRequest({ continuation: { turns, tokens } });
    if (request) armContinuationAllowance(scope.identity, "profile", from, request);
  };
  const rounds = async (guard: ReturnType<typeof fixture>, most: number) => {
    const run = conversation();
    let kept = 0;
    for (let i = 0; i < most; i++)
      if (
        await continueBeforeSettle({
          admitted: guard.admitted,
          journal: run.journal,
          requestId: "r",
        })
      )
        kept++;
    return kept;
  };
  afterEach(() => revokeContinuationAllowance(scope.identity));

  it("lifts the profile limit for its package up to its turns, then ends", async () => {
    grant(8);
    expect(await rounds(fixture([always]), 12)).toBe(8);
    expect(await rounds(fixture([always]), 12)).toBe(3);
  });

  it("is capped by the host's ceiling whatever the package asks", async () => {
    grant(1_000_000, Number.MAX_SAFE_INTEGER);
    expect(await rounds(fixture([always]), ALLOWANCE_MAX_TURNS + 5)).toBe(ALLOWANCE_MAX_TURNS);
  });

  it("is ignored when malformed, for another package, or when the profile never continues", async () => {
    for (const bad of [0, -1, 1.5, "9", null]) {
      grant(bad);
      expect(await rounds(fixture([always]), 6)).toBe(3);
    }
    grant(8, 1000, { origin: "origin", id: "someone-else" });
    expect(await rounds(fixture([always]), 6)).toBe(3);
    grant(8);
    const off = fixture([always]);
    Object.assign(off.admitted.admission.profile.profile, {
      sections: { context: { values: { maxContinuationsPerTurn: 0 } } },
    });
    expect(await rounds(off, 4)).toBe(0);
  });

  it("ends when its tokens are spent, the message changes, the profile changes or Stop is pressed", async () => {
    grant(20, 100);
    const spent = fixture([always]);
    expect(await rounds(spent, 3)).toBe(3);
    expect(debitContinuationAllowance(scope.identity, { inputTokens: 60, outputTokens: 0 })).toBe(
      "counted",
    );
    expect(debitContinuationAllowance(scope.identity, { inputTokens: 30, outputTokens: 30 })).toBe(
      "spent",
    );
    expect(await rounds(spent, 3)).toBe(0);

    grant(20);
    const moved = fixture([always]);
    expect(await rounds(moved, 3)).toBe(3);
    Object.assign(moved.admitted.admission.scope, {
      submissionId: "typed-later",
    });
    expect(await rounds(moved, 3)).toBe(0);
    expect(await rounds(fixture([always]), 6)).toBe(3);

    grant(20);
    const switched = fixture([always]);
    Object.assign(switched.admitted.admission, { profileId: "other" });
    expect(await rounds(switched, 6)).toBe(3);
    expect(await rounds(fixture([always]), 6)).toBe(3);

    grant(20);
    const stopped = fixture([always]);
    const abort = new AbortController();
    abort.abort();
    const run = conversation();
    await continueBeforeSettle({
      admitted: stopped.admitted,
      journal: run.journal,
      requestId: "r",
      signal: abort.signal,
    });
    expect(await rounds(fixture([always]), 6)).toBe(3);
  });

  it("ends when the package lets the turn settle", async () => {
    grant(20);
    let answers = 0;
    const flaky = fixture([
      {
        ...always,
        handle: () =>
          ++answers > 5 ? { decision: "settle" } : { decision: "continue", instruction: "x" },
      },
    ]);
    expect(await rounds(flaky, 12)).toBe(5);
    expect(await rounds(fixture([always]), 6)).toBe(3);
  });

  it("counts cached input as well as output, so the cap bounds real usage", async () => {
    grant(20, 100_000);
    // inputTokens already includes the cached part (see neutralUsage): 90k cached + 5k fresh + 10k out.
    expect(
      debitContinuationAllowance(scope.identity, { inputTokens: 95_000, outputTokens: 10_000 }),
    ).toBe("spent");
    expect(await rounds(fixture([always]), 6)).toBe(3);
  });

  it("ends at once, and says so, when a model call reported no usage", async () => {
    grant(20);
    for (const missing of [
      { inputTokens: null, outputTokens: 5 },
      { inputTokens: 5, outputTokens: null },
      {},
    ]) {
      grant(20);
      expect(debitContinuationAllowance(scope.identity, missing)).toBe("unreported");
      expect(await rounds(fixture([always]), 6)).toBe(3);
    }
    expect(debitContinuationAllowance(scope.identity, { inputTokens: 1, outputTokens: 1 })).toBe(
      "none",
    );
  });

  it("never replaces or refills an allowance a turn is using, and refuses a second request meanwhile", async () => {
    const request = { turns: 20, tokens: 1_000 };
    grant(20, 1_000);
    const first = beginContinuationRequest(scope.identity);
    expect(first).toHaveProperty("end");
    // Another request while the prompt waits is refused.
    expect(beginContinuationRequest(scope.identity)).toHaveProperty("refused");
    if ("end" in first) first.end();
    // An allowance armed but not yet used may be replaced by what the person allows again.
    expect(armContinuationAllowance(scope.identity, "profile", grantee, request)).toBe(true);
    expect(await rounds(fixture([always]), 2)).toBe(2);
    debitContinuationAllowance(scope.identity, { inputTokens: 600, outputTokens: 0 });
    // In use now: a request is refused and an arm cannot refill the tokens.
    expect(beginContinuationRequest(scope.identity)).toHaveProperty("refused");
    expect(armContinuationAllowance(scope.identity, "profile", grantee, request)).toBe(false);
    expect(debitContinuationAllowance(scope.identity, { inputTokens: 500, outputTokens: 0 })).toBe(
      "spent",
    );
  });
});

it("a limit of zero, a stopped turn or a plugin that lets it settle never continues", async () => {
  const run = conversation();
  const off = fixture([always]);
  Object.assign(off.admitted.admission.profile.profile, {
    sections: { context: { values: { maxContinuationsPerTurn: 0 } } },
  });
  expect(
    await continueBeforeSettle({ admitted: off.admitted, journal: run.journal, requestId: "r" }),
  ).toBe(false);
  const stopped = new AbortController();
  stopped.abort();
  const on = fixture([always]);
  expect(
    await continueBeforeSettle({
      admitted: on.admitted,
      journal: run.journal,
      requestId: "r",
      signal: stopped.signal,
    }),
  ).toBe(false);
  const quiet = fixture([settle({ decision: "settle" })]);
  expect(
    await continueBeforeSettle({ admitted: quiet.admitted, journal: run.journal, requestId: "r" }),
  ).toBe(false);
  expect(run.records).toEqual([]);
});

it("a request hook's owner may publish presentation, keep its own state, read the run's tool list and ask the background model, nothing else", async () => {
  const hooked = fixture([
    { id: "panel", phase: "tool.before_effect", handle: () => ({ status: "unchanged" }) },
  ]);
  await executeFileToolBatch(
    hooked.admitted,
    [read],
    undefined,
    undefined,
    undefined,
    tools().journal,
  );
  expect(hooked.owners.map((owner) => owner.permissionCeiling)).toEqual([
    ["presentation.publish", "state.read", "state.write", "tool.catalog", "model.background"],
  ]);
});
