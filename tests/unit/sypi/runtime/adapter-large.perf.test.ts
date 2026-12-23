import { expect, it } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import {
  createRuntimeAdapter,
  type RuntimeView,
} from "../../../../apps/sypi/src/runtime/adapter.ts";

const projection = {
  identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
  submissions: [],
  waitingApprovals: [],
  recent: [],
} as unknown as RuntimeView["projection"];

it("ingests a 10,000-message saved session in linear time", () => {
  const client = createClientStore({ schedule: () => () => undefined });
  const adapter = createRuntimeAdapter(client);
  const transcript: RuntimeView["transcript"] = Array.from({ length: 20_000 }, (_, i) => {
    const kind = i % 2 === 0 ? "user" : "assistant";
    return { id: `m${i}`, kind, status: "completed", title: kind, content: `Answer ${i}` } as const;
  });
  // This thread's CPU time: a loaded machine stretches the wall clock, not the work.
  const started = process.threadCpuUsage();
  adapter.ingest({ profile: { label: "P" }, projection, transcript });
  client.flush();
  const spent = process.threadCpuUsage(started);
  expect(client.get().entities.sessions["s"]?.messageIds).toHaveLength(20_000);
  expect((spent.user + spent.system) / 1000).toBeLessThan(1500);
});
