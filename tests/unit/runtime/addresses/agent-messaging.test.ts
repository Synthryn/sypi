import { chmodSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import { createAddressRuntime } from "../../../../packages/runtime/src/addresses/index.ts";
import type { AddressRuntime } from "../../../../packages/runtime/src/addresses/runtime.ts";
import { createArtifactStore } from "../../../../packages/runtime/src/addresses/kinds-runtime.ts";
import {
  AgentInbox,
  sessionMailbox,
  type ChildAgent,
  type PeerInfo,
} from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import { AddressError, type AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";

type Lifecycle = ChildAgent["lifecycle"];
const agent = (runId: string, lifecycle: Lifecycle, text: string | null = null): ChildAgent =>
  ({
    child: { execution: { runId } },
    parent: { identity: { sessionId: "s1" } },
    role: { label: "Worker" },
    lifecycle,
    outcome: lifecycle === "terminal" ? "completed" : null,
    result: text === null ? null : { revision: "1", text },
  }) as unknown as ChildAgent;

const state = mkdtempSync(join(tmpdir(), "agent-messaging-"));
const artifacts = join(state, "out");
mkdirSync(artifacts, { mode: 0o700 });
chmodSync(artifacts, 0o700);

interface Fixture {
  readonly runtime: AddressRuntime;
  readonly inbox: AgentInbox;
  readonly stopped: string[];
  readonly woken: string[];
  readonly clock: { now: number };
}

function fixture(
  options: {
    children?: ChildAgent[];
    peers?: PeerInfo[];
    package?: boolean;
    wake?: boolean;
  } = {},
): Fixture {
  const clock = { now: 1_000_000 };
  const inbox = new AgentInbox(() => clock.now);
  const children = options.children ?? [];
  const stopped: string[] = [];
  const woken: string[] = [];
  const runtime = createAddressRuntime({
    jobs: new JobManager(),
    artifacts: createArtifactStore(() => artifacts),
    docsDirectory: undefined,
    inbox,
    agents: {
      children: () => children,
      // A peer of another profile is held by the runtime too; the port only returns the caller's.
      peers: (_except, profile) => (profile === "p" ? (options.peers ?? []) : []),
      clients: () => [],
      retarget: () => "",
      childAgents: () => options.package ?? true,
      stop: (id) => {
        stopped.push(id);
        return true;
      },
      wake: async (id) => {
        woken.push(id);
        return options.wake ?? true;
      },
    },
    sessions: { list: () => [], transcript: async () => undefined },
    history: {
      list: async () => [],
      transcript: async () => undefined,
      own: async () => undefined,
    },
    attachments: { list: async () => undefined },
    plugins: () => [],
  });
  return { runtime, inbox, stopped, woken, clock };
}

const run = (overrides: Partial<AddressRun> = {}): AddressRun => ({
  sessionKey: "key-1",
  sessionId: "s1",
  runId: "root",
  profileId: "p",
  scope: {} as AddressRun["scope"],
  profile: {} as AddressRun["profile"],
  configRevision: "rev",
  writes: true,
  workspaceRoot: state,
  workspaceReadable: false,
  settings: [],
  skills: [],
  rules: async () => undefined,
  outputs: { list: async () => [], read: async () => undefined },
  ...overrides,
});
const asChild = (runId: string): AddressRun => run({ runId, parentRunId: "root" });

describe("delivery", () => {
  it("hands a running child its message at the next step without an inbox read", async () => {
    const { runtime, inbox } = fixture({ children: [agent("c1", "running")] });
    const receipt = await runtime.write(run(), "@agents/c1", "use the v2 API", "create");
    expect(receipt).toMatch(/^delivered to c1/u);
    // The request context of the child's next step is built from its mailbox alone.
    const carried = inbox.context(["c1", sessionMailbox("s-child")], "sub-1");
    expect(carried).toContain("From agent root: use the v2 API");
    expect(carried).toContain("not from the user");
    // Every request of the same submission repeats it; a later submission does not.
    expect(inbox.context(["c1"], "sub-1")).toBe(carried);
    expect(inbox.context(["c1"], "sub-2")).toBeUndefined();
    // And the child can still read it, with the sender.
    expect(await runtime.read(asChild("c1"), "@agents/inbox")).toContain(
      "from root: use the v2 API",
    );
  });

  it("holds a message for a child that has not started, and refuses a finished one", async () => {
    const { runtime, inbox } = fixture({
      children: [agent("waiting", "queued"), agent("done", "terminal", "ok")],
    });
    expect(await runtime.write(run(), "@agents/waiting", "hello", "create")).toBe(
      "queued for waiting until it starts",
    );
    expect(inbox.context(["waiting"], "first-step")).toContain("hello");
    const refused = runtime.write(run(), "@agents/done", "hello", "create");
    await expect(refused).rejects.toBeInstanceOf(AddressError);
    await expect(refused).rejects.toThrow(/not running: @agents\/done has finished/u);
    expect(inbox.read("done")).toEqual([]);
  });

  it("delivers child to parent, quietly with ?progress, and sibling to sibling", async () => {
    const { runtime, inbox } = fixture({
      children: [agent("a", "running"), agent("b", "running")],
    });
    expect(await runtime.write(asChild("a"), "@agents/parent", "found it", "create")).toMatch(
      /^delivered to the parent/u,
    );
    expect(
      await runtime.write(asChild("a"), "@agents/root?progress", "half way", "create"),
    ).toMatch(/^progress note/u);
    const parent = inbox.context(["root"], "turn");
    expect(parent).toContain("From agent a: found it");
    expect(parent).toContain("From agent a (quiet note): half way");
    expect(await runtime.write(asChild("a"), "@agents/b", "can you check x", "create")).toMatch(
      /^delivered to b/u,
    );
    expect(inbox.context(["b"], "turn")).toContain("From agent a: can you check x");
    // A progress note goes only to the parent.
    await expect(runtime.write(asChild("a"), "@agents/b?progress", "x", "create")).rejects.toThrow(
      /goes to the parent/u,
    );
    // A top-level run has no parent to write to.
    await expect(runtime.write(run(), "@agents/parent", "x", "create")).rejects.toThrow(
      /not started by an agent/u,
    );
  });

  it("broadcasts to live agents from the top level only", async () => {
    const { runtime, inbox } = fixture({
      children: [agent("a", "running"), agent("b", "queued"), agent("done", "terminal")],
    });
    await expect(runtime.write(asChild("a"), "@agents/all", "x", "create")).rejects.toThrow(
      /top-level/u,
    );
    expect(inbox.read("b")).toEqual([]);
    const receipt = await runtime.write(run(), "@agents/all", "wrap up", "create");
    expect(receipt).toContain("delivered to 1 running, queued for 1");
    expect(inbox.context(["a"], "t")).toContain("From agent root (quiet note): wrap up");
    expect(inbox.read("done")).toEqual([]);
    await expect(runtime.write(run(), "@agents/all?progress", "x", "create")).rejects.toThrow(
      /never \?progress/u,
    );
  });
});

describe("sessions of the same profile", () => {
  const peers: PeerInfo[] = [
    { id: "busy", title: "B", status: "running", latest: "compiling" },
    { id: "idle", title: "I", status: "idle", latest: "done" },
  ];

  it("delivers to a running turn and wakes an idle session", async () => {
    const { runtime, inbox, woken } = fixture({ peers });
    expect(await runtime.read(run(), "@agents/peers/busy")).toContain("compiling");
    expect(await runtime.write(run(), "@agents/peers/busy", "stop at 5", "create")).toMatch(
      /^delivered to session busy/u,
    );
    expect(woken).toEqual([]);
    expect(await runtime.write(run(), "@agents/peers/idle", "please review", "create")).toMatch(
      /^woken: session idle/u,
    );
    expect(woken).toEqual(["idle"]);
    expect(inbox.context([sessionMailbox("idle")], "its-turn")).toContain(
      "From agent root: please review",
    );
  });

  it("queues for the next turn when no turn can be started", async () => {
    const { runtime, inbox } = fixture({ peers, wake: false });
    expect(await runtime.write(run(), "@agents/peers/idle", "later", "create")).toBe(
      "queued for session idle until its next turn",
    );
    expect(inbox.read(sessionMailbox("idle"))).toHaveLength(1);
  });

  it("refuses another profile's session while a same-profile peer works", async () => {
    const { runtime, inbox } = fixture({ peers });
    await expect(
      runtime.write(run({ profileId: "other" }), "@agents/peers/busy", "x", "create"),
    ).rejects.toThrow(/not another session of this profile/u);
    await expect(runtime.read(run({ profileId: "other" }), "@agents/peers/busy")).rejects.toThrow(
      /not another session of this profile/u,
    );
    expect(inbox.read(sessionMailbox("busy"))).toEqual([]);
    expect(await runtime.write(run(), "@agents/peers/busy", "x", "create")).toContain("busy");
  });
});

describe("reads", () => {
  const result = JSON.stringify({ files: [{ name: "a.ts", bugs: 2 }], summary: "two bugs" });

  it("drills into a JSON result and says when a path is absent", async () => {
    const { runtime } = fixture({ children: [agent("c1", "terminal", result)] });
    expect(await runtime.read(run(), "@agents/c1/summary")).toBe("two bugs");
    expect(await runtime.read(run(), "@agents/c1/files/0/bugs")).toBe("2");
    expect(JSON.parse(await runtime.read(run(), "@agents/c1/files/0"))).toEqual({
      name: "a.ts",
      bugs: 2,
    });
    expect(await runtime.read(run(), "@agents/c1/files/3/name")).toBe(
      "absent: @agents/c1/files/3/name",
    );
    expect(await runtime.read(run(), "@agents/c1/nothing")).toBe("absent: @agents/c1/nothing");
    // Not JSON, or not finished: a clear error, never a guess.
    const text = fixture({ children: [agent("c2", "terminal", "plain words")] });
    await expect(text.runtime.read(run(), "@agents/c2/summary")).rejects.toThrow(/no JSON result/u);
    const open = fixture({ children: [agent("c3", "running")] });
    await expect(open.runtime.read(run(), "@agents/c3/summary")).rejects.toThrow(/no result yet/u);
  });

  it("lists received messages with their senders, from every mailbox of the run", async () => {
    const { runtime, inbox, clock } = fixture({ children: [agent("c1", "running")] });
    expect(await runtime.read(run(), "@agents/inbox")).toBe("@agents/inbox: no messages");
    inbox.post("root", "c1", "first", false);
    clock.now += 10;
    inbox.post(sessionMailbox("s1"), "other-run", "second", false);
    const text = await runtime.read(run(), "@agents/inbox");
    expect(text.indexOf("from c1: first")).toBeGreaterThan(-1);
    expect(text.indexOf("from other-run: second")).toBeGreaterThan(text.indexOf("from c1"));
    // A child never reads its session's mailbox: that one belongs to the top-level run.
    expect(await runtime.read(asChild("c1"), "@agents/inbox")).toBe("@agents/inbox: no messages");
  });
});

describe("stop", () => {
  it("cancels through the runtime from the top level, at the exec tier", async () => {
    const { runtime, stopped } = fixture({
      children: [agent("c1", "running"), agent("c2", "running"), agent("done", "terminal", "ok")],
    });
    expect(runtime.tier(run(), "@agents/c1/stop", "write")).toBe("exec");
    expect(runtime.tier(run(), "@agents/c1", "write")).toBe("write");
    expect(await runtime.write(run(), "@agents/c1/stop", "", "create")).toContain("stopping c1");
    expect(stopped).toEqual(["c1"]);
    // A sibling or child cannot stop; a finished agent is not running.
    await expect(runtime.write(asChild("c2"), "@agents/c1/stop", "", "create")).rejects.toThrow(
      /top-level/u,
    );
    await expect(runtime.write(run(), "@agents/done/stop", "", "create")).rejects.toThrow(
      /not running/u,
    );
    await expect(
      runtime.write(run({ writes: false }), "@agents/c1/stop", "", "create"),
    ).rejects.toThrow(/read-only/u);
    expect(stopped).toEqual(["c1"]);
  });
});

describe("the subagents package", () => {
  it("hides child-agent paths while it is disabled and keeps peers", async () => {
    const off = fixture({
      children: [agent("c1", "running")],
      peers: [{ id: "busy", title: "B", status: "running", latest: "x" }],
      package: false,
    });
    const listing = await off.runtime.read(run(), "@agents");
    expect(listing).not.toContain("c1");
    expect(listing).toContain("peers");
    expect(listing).toContain("subagents package");
    for (const path of ["@agents/c1", "@agents/all", "@agents/parent", "@agents/c1/stop"])
      await expect(off.runtime.write(run(), path, "x", "create")).rejects.toThrow(
        /subagents package/u,
      );
    await expect(off.runtime.read(run(), "@agents/c1")).rejects.toThrow(/subagents package/u);
    expect(await off.runtime.write(run(), "@agents/peers/busy", "x", "create")).toContain("busy");
    const on = fixture({ children: [agent("c1", "running")] });
    expect(await on.runtime.read(run(), "@agents")).toContain("c1");
  });
});

describe("bounds", () => {
  it("stops two agents trading messages forever, then allows them again later", async () => {
    const { runtime, clock } = fixture({ children: [agent("a", "running")] });
    for (let i = 0; i < 6; i++) await runtime.write(run(), "@agents/a", `ping ${i}`, "create");
    await expect(runtime.write(run(), "@agents/a", "ping 6", "create")).rejects.toThrow(
      /too many messages/u,
    );
    clock.now += 61_000;
    expect(await runtime.write(run(), "@agents/a", "ping 7", "create")).toMatch(/^delivered/u);
  });

  it("caps what a recipient holds unread, and frees room once it has read", async () => {
    const { inbox, clock } = fixture();
    for (let i = 0; i < 32; i++) {
      clock.now += 61_000;
      inbox.post("a", `s${i % 2}`, `m${i}`, false);
    }
    clock.now += 61_000;
    expect(() => inbox.post("a", "s9", "one more", false)).toThrow(/has not read/u);
    inbox.context(["a"], "turn");
    inbox.post("a", "s9", "one more", false);
    expect(inbox.read("a")).toHaveLength(32);
    expect(inbox.read("a").at(-1)?.text).toBe("one more");
  });

  it("refuses an over-long message through the write size cap", async () => {
    const { runtime } = fixture({ children: [agent("a", "running")] });
    await expect(
      runtime.write(run(), "@agents/a", "x".repeat(5000), "create"),
    ).rejects.toBeInstanceOf(AddressError);
  });
});
