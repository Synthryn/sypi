import { describe, expect, it } from "vitest";
import { createSubagentMockLoop } from "../src/core/subagent-mock-loop.ts";
import { createSubagentToolDefinition } from "../src/core/tools/subagent.ts";

function resultText(
  result: Awaited<ReturnType<ReturnType<typeof createSubagentToolDefinition>["execute"]>>,
): string {
  const [content] = result.content;
  return content?.type === "text" ? content.text : "";
}

describe("zero-extension subagent mock loop", () => {
  it("executes every package agent operation under the parent authority ceiling", async () => {
    const adapter = createSubagentMockLoop({
      allowedTools: ["read", "grep"],
      childCeiling: (tools) => JSON.stringify({ posture: "suggest", tools }),
    });
    const tool = createSubagentToolDefinition(adapter);
    const call = async (params: Parameters<typeof adapter.execute>[0]) =>
      tool.execute("mock-call", params, undefined, () => {}, {} as never);

    const first = await call({ op: "spawn", name: "reader", task: "inspect", ticket: "T-1" });
    const second = await call({
      op: "spawn",
      name: "writer",
      task: "patch",
      ticket: "T-1",
      worktree: true,
    });
    const firstId = first.details?.id;
    const secondId = second.details?.id;
    expect(firstId).toBe("mock-1");
    expect(secondId).toBe("mock-2");
    expect(adapter.records()[0]?.authorityCeiling).toBe(
      '{"posture":"suggest","tools":["read","grep"]}',
    );

    expect((await call({ op: "list" })).details?.count).toBe(2);
    expect((await call({ op: "status", id: firstId })).details?.op).toBe("status");
    expect((await call({ op: "send", id: firstId, message: "focus docs" })).details?.op).toBe(
      "send",
    );
    expect(resultText(await call({ op: "collisions", tickets: ["T-1"] }))).toContain("T-1");
    expect((await call({ op: "ask", question: "may I continue?" })).details?.count).toBe(1);
    expect((await call({ op: "ping", message: "still working" })).details?.op).toBe("ping");
    expect(adapter.settle(firstId ?? "", "done")).toBe(true);
    expect(resultText(await call({ op: "wait", id: firstId }))).toContain('"status":"done"');
    expect((await call({ op: "merge", id: firstId })).details?.op).toBe("merge");
    expect(resultText(await call({ op: "cancel", id: secondId }))).toContain(
      '"status":"cancelled"',
    );
  });

  it("fails closed for malformed requests and an aborted package call", async () => {
    const adapter = createSubagentMockLoop();
    const aborted = new AbortController();
    aborted.abort();

    expect((await adapter.execute({ op: "spawn" }, {} as never, undefined)).isError).toBe(true);
    expect(
      (await adapter.execute({ op: "list" }, {} as never, aborted.signal)).content[0]?.text,
    ).toBe("subagents: request cancelled");
    expect(
      (await adapter.execute({ op: "merge", id: "missing" }, {} as never, undefined)).isError,
    ).toBe(true);
  });
});
