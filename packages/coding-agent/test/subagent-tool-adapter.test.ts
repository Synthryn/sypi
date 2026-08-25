import { describe, expect, it } from "vitest";
import { createInteractiveToolRegistration } from "../src/core/interactive-tool-host.ts";
import { createSubagentToolAdapter } from "../src/core/tools/subagent.ts";

describe("createSubagentToolAdapter", () => {
  it("routes a manager executor through its package transaction", async () => {
    const transactions = createInteractiveToolRegistration();
    await transactions.start("first");
    const context = {} as never;
    let receivedSignal: AbortSignal | undefined;
    const adapter = createSubagentToolAdapter({
      catalog: " Agents: reviewer — Reviews diffs.",
      transactions,
      async execute(params, receivedContext, signal) {
        expect(receivedContext).toBe(context);
        receivedSignal = signal;
        return { content: [{ type: "text", text: params.op }], details: { op: params.op } };
      },
    });

    const result = await adapter.execute({ op: "list" }, context, undefined);

    expect(result.content[0]?.text).toBe("list");
    expect(receivedSignal?.aborted).toBe(false);
    expect(adapter.catalog).toContain("reviewer");
  });

  it("keeps competing hosts independent and cancels only its own manager execution", async () => {
    const firstTransactions = createInteractiveToolRegistration();
    const secondTransactions = createInteractiveToolRegistration();
    await firstTransactions.start("first");
    await secondTransactions.start("second");
    let firstAborted = false;
    const first = createSubagentToolAdapter({
      transactions: firstTransactions,
      execute: async (_params, _ctx, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            "abort",
            () => {
              firstAborted = signal.aborted;
              resolve({ content: [{ type: "text", text: "first" }], details: { op: "list" } });
            },
            { once: true },
          );
        }),
    });
    const second = createSubagentToolAdapter({
      transactions: secondTransactions,
      execute: async () => ({
        content: [{ type: "text", text: "second" }],
        details: { op: "list" },
      }),
    });

    const pending = first.execute({ op: "list" }, {} as never, undefined);
    await firstTransactions.start("replacement");
    expect((await second.execute({ op: "list" }, {} as never, undefined)).content[0]?.text).toBe(
      "second",
    );
    await pending;

    expect(firstAborted).toBe(true);
  });
});
