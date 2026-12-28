import { describe, expect, it } from "vitest";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import {
  attachFixture,
  createFixtureRuntime,
  FIXTURE_SCRIPTS,
  manualClock,
  type FixtureScriptName,
} from "../../../../apps/sypi/src/testing/fixture/index.ts";
import { prose } from "../../../../apps/sypi/src/testing/fixture/scripts.ts";
import {
  createRuntimeAdapter,
  type RuntimeView,
} from "../../../../apps/sypi/src/runtime/adapter.ts";
import { systemEntryText } from "../../../../apps/sypi/src/features/session-commands/marker.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";

const SESSION = "fixture-session";

const toolEntry = (id: string, status: "completed" | "failed" | "unknown") => ({
  id,
  kind: "tool" as const,
  status,
  tool: "bash",
  content: "",
});

/** Plays a script to its end and returns the client store the adapter filled plus the last view. */
async function play(name: FixtureScriptName) {
  const clock = manualClock();
  const runtime = createFixtureRuntime({
    script: FIXTURE_SCRIPTS[name],
    clock,
    autoApprove: { afterMs: 100, decision: "approved" },
  });
  const attached = attachFixture(runtime);
  const client = createClientStore({ schedule: () => () => undefined });
  const adapter = createRuntimeAdapter(client);
  const view = (): RuntimeView => attached.snapshot.get();
  attached.snapshot.subscribe(() => adapter.ingest(view()));
  adapter.ingest(view());
  const done = runtime.run();
  await clock.drain();
  await done;
  client.flush();
  return { client, adapter, view, runtime };
}

const emptyProjection = () => {
  const replay = replayEventProjection(
    new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
        cursor: "0",
        state: {
          submissions: [],
          completedStreams: [],
          waitingApprovals: [],
          runtime: "active",
        },
        recent: [],
      })}\n`,
    ),
    [],
  );
  if (replay.status !== "applied") throw new Error("test snapshot must be valid");
  return replay.projection;
};
describe("runtime adapter", () => {
  it("turns an answer into a user message, an assistant text block and a finished run", async () => {
    const { client } = await play("answer");
    const { entities, activeSessionId } = client.get();
    expect(activeSessionId).toBe(SESSION);
    const session = entities.sessions[SESSION];
    expect(session?.title).toBe("");
    expect(session?.messageIds).toEqual(["user-1", "assistant-1"]);
    expect(entities.messages["user-1"]?.role).toBe("user");
    expect(entities.blocks["user-1:text"]?.text).toBe("Explain how the fixture works.");
    expect(entities.messages["assistant-1"]?.role).toBe("assistant");
    expect(entities.blocks["assistant-1:text"]?.text).toBe(`${prose(40)}.`);
    expect(Object.values(entities.runs).map((run) => run.status)).toEqual(["done"]);
  });

  it("keeps thinking apart from the answer", async () => {
    const { client } = await play("thinking");
    const { blocks } = client.get().entities;
    expect(blocks["thinking-1:thinking"]?.kind).toBe("thinking");
    expect(blocks["thinking-1:thinking"]?.text).toBe(`${prose(30, 3)}.`);
    expect(blocks["assistant-1:text"]?.kind).toBe("text");
  });

  it("maps tools, their output and the approval decision", async () => {
    const { client } = await play("tools");
    const { toolCalls, approvals } = client.get().entities;
    expect(toolCalls["tool-read-1"]).toMatchObject({ name: "read", status: "done" });
    expect(toolCalls["tool-read-1"]?.output.split("\n").filter(Boolean)).toHaveLength(12);
    expect(toolCalls["tool-edit-1"]?.status).toBe("done");
    expect(toolCalls["tool-bash-1"]?.output.split("\n").filter(Boolean)).toHaveLength(400);
    expect(approvals["approval-1"]?.status).toBe("approved");
  });

  it("reports a stopped run as cancelled and keeps the text it had", async () => {
    const { client } = await play("cancellation");
    const { runs, blocks } = client.get().entities;
    expect(Object.values(runs).map((run) => run.status)).toEqual(["cancelled"]);
    expect(blocks["assistant-1:text"]?.text.length).toBeGreaterThan(0);
  });

  it("replaying the same view changes nothing, even through a new adapter after a reattach", async () => {
    const { client, adapter, view } = await play("tools");
    const before = client.get();
    adapter.ingest(view());
    adapter.ingest(view());
    createRuntimeAdapter(client).ingest(view());
    client.flush();
    expect(client.get().entities).toBe(before.entities);
    expect(before.entities.sessions[SESSION]?.cursor).toBeGreaterThan(0);
  });

  it("a late attach to a finished run sees the whole transcript at once", async () => {
    const { view } = await play("tools");
    const late = createClientStore({ schedule: () => () => undefined });
    createRuntimeAdapter(late).ingest(view());
    late.flush();
    const { toolCalls, runs } = late.get().entities;
    expect(toolCalls["tool-bash-1"]?.status).toBe("done");
    expect(Object.values(runs).map((run) => run.status)).toEqual(["done"]);
  });

  it("maps the intent, tool timing and todos of a run into the activity entities", async () => {
    const { client } = await play("tools");
    const { activity, toolTimings } = client.get().entities;
    expect(activity[SESSION]?.intent).toBe("Reading the app entry point");
    expect(activity[SESSION]?.todos.map((phase) => phase.name)).toEqual(["Greeting"]);
    expect(toolTimings["tool-read-1"]).toMatchObject({ tool: "read", status: "completed" });
    expect(toolTimings["tool-bash-1"]).toMatchObject({ tool: "bash", status: "completed" });
    expect(toolTimings["tool-edit-1"]?.status).toBe("completed");
  });

  it("a late attach sees the todos and finished tool timing", async () => {
    const { view } = await play("tools");
    const late = createClientStore({ schedule: () => () => undefined });
    createRuntimeAdapter(late).ingest(view());
    late.flush();
    const { activity, toolTimings } = late.get().entities;
    expect(activity[SESSION]?.todos[0]?.items).toHaveLength(3);
    expect(toolTimings["tool-read-1"]?.status).toBe("completed");
  });

  it("a waiting approval arrives with what it asks for, even when the description came later", async () => {
    const clock = manualClock();
    const runtime = createFixtureRuntime({ script: FIXTURE_SCRIPTS.tools, clock });
    const attached = attachFixture(runtime);
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const done = runtime.run();
    await clock.drain(); // runs until the approval waits
    const view = attached.snapshot.get();
    adapter.ingest({ ...view, approvalDetails: {} });
    client.flush();
    expect(client.get().entities.approvals["approval-1"]).toMatchObject({ status: "pending" });
    expect(client.get().entities.approvals["approval-1"]?.detail).toBeUndefined();
    adapter.ingest(view);
    client.flush();
    expect(client.get().entities.approvals["approval-1"]?.detail).toMatchObject({ tool: "edit" });
    runtime.cancel();
    await clock.drain();
    await done;
  });

  it("stopping while an approval waits resolves it, so its card can close", async () => {
    const clock = manualClock();
    const runtime = createFixtureRuntime({ script: FIXTURE_SCRIPTS.tools, clock });
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const attached = attachFixture(runtime);
    const done = runtime.run();
    await clock.drain(); // runs until the approval waits
    runtime.cancel();
    await clock.drain();
    await done;
    adapter.ingest(attached.snapshot.get());
    client.flush();
    expect(client.get().entities.approvals["approval-1"]?.status ?? "gone").not.toBe("pending");
  });

  it("a snapshot's todos alone reach the activity entity, and a cleared list clears it", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const todos = [{ name: "Plan", items: [{ content: "one", status: "pending" as const }] }];
    const base = {
      profile: { label: "Default" },
      projection: emptyProjection(),
      transcript: [],
    };
    adapter.ingest({ ...base, activity: { todos, intent: null, tools: [], asks: [], jobs: [] } });
    client.flush();
    expect(client.get().entities.activity["s"]?.todos).toEqual(todos);
    adapter.ingest({
      ...base,
      activity: { todos: [], intent: null, tools: [], asks: [], jobs: [] },
    });
    client.flush();
    expect(client.get().entities.activity["s"]?.todos).toEqual([]);
  });

  it("does not call the runtime's idle prompt slot a run", () => {
    const execution = {
      profileId: "p",
      runId: "r",
      generation: "g",
      configRevision: "c",
    };
    const frame = new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
        cursor: "0",
        state: {
          submissions: [
            {
              clientId: "c",
              submissionId: "ready-1",
              disposition: "started",
              execution,
              terminal: null,
            },
          ],
          completedStreams: [],
          waitingApprovals: [],
          runtime: "active",
        },
        recent: [],
      })}\n`,
    );
    const replay = replayEventProjection(frame, []);
    if (replay.status !== "applied") throw new Error("test snapshot must be valid");
    const client = createClientStore({ schedule: () => () => undefined });
    createRuntimeAdapter(client).ingest({
      profile: { label: "Default" },
      projection: replay.projection,
      transcript: [],
    });
    client.flush();
    expect(client.get().entities.runs).toEqual({});
  });

  describe("tool details from the runtime", () => {
    const ingest = (transcript: RuntimeView["transcript"]) => {
      const client = createClientStore({ schedule: () => () => undefined });
      const adapter = createRuntimeAdapter(client);
      const projection = emptyProjection();
      return {
        client,
        show: (rows: RuntimeView["transcript"]) => {
          adapter.ingest({ profile: { label: "P" }, projection, transcript: rows });
          client.flush();
        },
        first: () => {
          adapter.ingest({ profile: { label: "P" }, projection, transcript });
          client.flush();
        },
      };
    };

    it("carries a command's arguments, exit code and duration to the tool call", () => {
      const input = JSON.stringify({ executable: "/bin/sh", argv: ["-c", "true"], cwd: "." });
      const { client, first } = ingest([
        {
          id: "tool-1",
          kind: "tool",
          status: "failed",
          title: "effect-1",
          content: "oops",
          tool: "command",
          input,
          exitCode: 3,
          durationMs: 420,
        },
      ]);
      first();
      const { toolCalls, toolTimings } = client.get().entities;
      expect(toolCalls["tool-1"]).toMatchObject({
        name: "command",
        input,
        output: "oops",
        status: "failed",
        exitCode: 3,
      });
      expect(toolTimings["tool-1"]).toMatchObject({ elapsedMs: 420, status: "failed" });
    });

    it("a user shell command is a run while it streams, with the exit code at the end", () => {
      const running = {
        id: "shell-1",
        kind: "tool" as const,
        status: "running" as const,
        title: "$ echo hi",
        content: "h",
        tool: "shell",
        input: JSON.stringify({ command: "echo hi" }),
      };
      const { client, show } = ingest([]);
      show([running]);
      expect(client.get().entities.runs["shell-1"]?.status).toBe("running");
      expect(client.get().entities.toolCalls["shell-1"]?.status).toBe("running");
      show([{ ...running, content: "hi\n" }]);
      expect(client.get().entities.toolCalls["shell-1"]?.output).toBe("hi\n");
      show([{ ...running, status: "completed", content: "hi\n", exitCode: 0, durationMs: 12 }]);
      const { runs, toolCalls } = client.get().entities;
      expect(runs["shell-1"]?.status).toBe("done");
      expect(toolCalls["shell-1"]).toMatchObject({ status: "done", exitCode: 0 });
    });

    it("an approval waiting outside the projection reaches the store and clears when answered", () => {
      const client = createClientStore({ schedule: () => () => undefined });
      const adapter = createRuntimeAdapter(client);
      const projection = emptyProjection();
      const detail = {
        tool: "command",
        arguments: "command: /bin/sh -c ls",
        scope: "this exact command",
      };
      adapter.ingest({
        profile: { label: "P" },
        projection,
        transcript: [],
        approvalDetails: { "ap-1": detail },
        waitingElsewhere: ["ap-1"],
      });
      client.flush();
      expect(client.get().entities.approvals["ap-1"]).toMatchObject({ status: "pending", detail });
      adapter.ingest({ profile: { label: "P" }, projection, transcript: [] });
      client.flush();
      expect(client.get().entities.approvals["ap-1"]?.status).toBe("denied");
    });
  });

  it("keeps an unconfirmed tool outcome apart from a success and from a confirmed failure", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    adapter.ingest({
      profile: { label: "P" },
      projection: emptyProjection(),
      transcript: [
        toolEntry("t-ok", "completed"),
        toolEntry("t-bad", "failed"),
        toolEntry("t-?", "unknown"),
      ],
    });
    client.flush();
    const calls = client.get().entities.toolCalls;
    expect([calls["t-ok"]?.status, calls["t-bad"]?.status, calls["t-?"]?.status]).toEqual([
      "done",
      "failed",
      "unknown",
    ]);
  });

  describe("compaction markers the runtime keeps in its transcript", () => {
    const marker = {
      id: "compaction-req-1",
      kind: "system" as const,
      status: "completed" as const,
      title: "compaction",
      content: "We chose SQLite.",
      replaced: 14,
    };
    const show = (settings: Record<string, Record<string, unknown>>) => {
      const client = createClientStore({ schedule: () => () => undefined });
      const config = testConfig(settings);
      const adapter = createRuntimeAdapter(client, {
        systemText: (entry) => systemEntryText(config.session, entry),
      });
      adapter.ingest({
        profile: { label: "P" },
        projection: emptyProjection(),
        transcript: [marker],
      });
      client.flush();
      return client.get().entities.blocks["compaction-req-1:text"]?.text;
    };

    it("reappear in a reloaded transcript as a system line in the user's words", () => {
      expect(show({})).toContain("Context compacted · 14 earlier records summarized");
      expect(show({})).toContain("We chose SQLite.");
      expect(show({ session: { compactMarker: "Compacted ({count})" } })).toContain(
        "Compacted (14)",
      );
      expect(show({ session: { compactShowSummary: false } })).not.toContain("SQLite");
    });
  });
});
