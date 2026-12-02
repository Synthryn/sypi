import { describe, expect, it } from "vitest";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import {
  createRuntimeAdapter,
  type RuntimeView,
} from "../../../../apps/sypi/src/runtime/adapter.ts";

const execution = { profileId: "p", runId: "r", generation: "g", configRevision: "c" };

/** A projection holding one turn, still running or ended. */
function turn(terminal: "completed" | null): RuntimeView["projection"] {
  const replay = replayEventProjection(
    new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
        cursor: "0",
        state: {
          submissions: [
            { clientId: "c", submissionId: "turn-1", disposition: "started", execution, terminal },
          ],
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
}

const reflect = (
  status: "running" | "completed",
  content: string,
): RuntimeView["transcript"][0] => ({
  id: "tool-turn-1-call-a",
  kind: "tool",
  status,
  title: "call-a",
  content,
  tool: "memory.reflect",
  input: '{"topic":"coffee"}',
});

function attach() {
  const client = createClientStore({ schedule: () => () => undefined });
  const adapter = createRuntimeAdapter(client);
  return {
    call: () => client.get().entities.toolCalls["tool-turn-1-call-a"],
    show: (projection: RuntimeView["projection"], transcript: RuntimeView["transcript"]) => {
      adapter.ingest({ profile: { label: "P" }, projection, transcript });
      client.flush();
    },
  };
}

describe("a delegated plugin call when its turn ends", () => {
  it("finishes with its result when the readback carries it", () => {
    const { call, show } = attach();
    show(turn(null), [reflect("running", "Tool result · outcome unknown")]);
    expect(call()?.status).toBe("running");
    show(turn("completed"), [reflect("completed", '{"kind":"proposed"}')]);
    expect(call()).toMatchObject({ status: "done", output: expect.stringContaining("proposed") });
  });

  it("does not stay running when the ended turn's readback no longer has the row", () => {
    const { call, show } = attach();
    show(turn(null), [reflect("running", "Tool result · outcome unknown")]);
    show(turn("completed"), []);
    expect(call()?.status).toBe("unknown");
  });

  it("does not stay running when the ended turn's readback still says running", () => {
    const { call, show } = attach();
    show(turn(null), [reflect("running", "Tool result · outcome unknown")]);
    show(turn("completed"), [reflect("running", "Tool result · outcome unknown")]);
    expect(call()?.status).toBe("unknown");
  });
});
