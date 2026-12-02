import { describe, expect, it } from "vitest";
import {
  runAdmittedAcpTurn,
  type AcpFailure,
} from "../../../../packages/runtime/src/agent/acp-turn.ts";
import { frame, selection, setup, type BoxAdmitted } from "./acp-turn.fixture.ts";

const asChild = (admitted: BoxAdmitted, tools: string[]): BoxAdmitted => {
  const { queue } = admitted.admission.receipt;
  const child = { snapshot: { role: { tools: tools.map((id) => ({ kind: "core", id })) } } };
  return {
    ...admitted,
    admission: {
      ...admitted.admission,
      receipt: {
        ...admitted.admission.receipt,
        queue: { ...queue, enqueue: { ...queue?.enqueue, child } },
      },
    },
  } as unknown as BoxAdmitted;
};

describe("a turn on the provider's own agent", () => {
  it("settles a card as stopped when the person stops the turn, and lets the next message go on", async () => {
    const controller = new AbortController();
    const box = await setup(
      {
        steps: [
          frame("tool_call", {
            toolCallId: "run-1",
            kind: "execute",
            title: "Run sleep 60",
            status: "in_progress",
            rawInput: { command: "sleep 60" },
          }),
          { untilCancelled: true },
        ],
      },
      (event) => {
        if (event.kind === "tool.started") controller.abort();
      },
    );
    const turn = await runAdmittedAcpTurn({
      admitted: box.admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
      signal: controller.signal,
    });
    box.agent.closeAll();
    expect(turn.status).toBe("stopped");
    const effects = (await box.journal.readSubmission(box.admitted.admission.scope))?.effects ?? [];
    expect(effects.map((effect) => effect.outcome)).toEqual(["cancelled"]);
  });

  it("offers the install, not a vague failure, when the agent is not installed", async () => {
    const box = await setup(undefined);
    const failures: [AcpFailure, string][] = [];
    const turn = await runAdmittedAcpTurn({
      admitted: box.admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
      onFailure: (failure, detail) => void failures.push([failure, detail]),
    });
    expect(turn.status).toBe("provider-failed");
    expect(failures).toHaveLength(1);
    expect(failures[0]?.[0]).toBe("provider-unreachable");
    expect(failures[0]?.[1]).toMatch(/not installed.*Approve its install/u);
  });

  it("refuses a child run whose role narrows the tools, but not one that holds them all", async () => {
    const run = async (tools: string[]) => {
      const box = await setup(undefined);
      const failures: string[] = [];
      await runAdmittedAcpTurn({
        admitted: asChild(box.admitted, tools),
        journal: box.journal,
        selection,
        agent: box.agent,
        workspaceDirectory: box.workspace,
        onFailure: (_failure, detail) => void failures.push(detail),
      });
      return failures;
    };
    expect(await run(["read"])).toEqual([expect.stringMatching(/child run whose role narrows/u)]);
    const all = ["read", "search", "workspace_search", "edit", "write", "command"];
    expect(await run(all)).toEqual([expect.stringMatching(/not installed/u)]);
  });
});
