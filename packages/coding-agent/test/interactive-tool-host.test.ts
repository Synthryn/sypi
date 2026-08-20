import { describe, expect, it } from "vitest";
import type { ExtensionUIDialogOptions } from "../src/core/extensions/types.ts";
import { createSubagentToolDefinition } from "../src/core/tools/subagent.ts";
import {
  createAskUserToolAdapter,
  createAskUserToolDefinition,
} from "../src/core/tools/ask-user.ts";
import { createInteractiveToolRegistration } from "../src/core/interactive-tool-host.ts";

describe("InteractiveToolRegistration", () => {
  it("installs each interactive definition once", () => {
    const registration = createInteractiveToolRegistration();
    const installed: string[] = [];

    expect(registration.register("ask_user", () => installed.push("ask_user"))).toBe(true);
    expect(registration.register("ask_user", () => installed.push("duplicate"))).toBe(false);
    expect(registration.register("agent", () => installed.push("agent"))).toBe(true);
    expect(installed).toEqual(["ask_user", "agent"]);
  });

  it("cancels a live tool before replacing its session generation", async () => {
    const registration = createInteractiveToolRegistration();
    await registration.start("first");
    let cancelled = false;
    const pending = registration.run("ask_user", async (signal) => {
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      cancelled = signal.aborted;
    });

    const replacement = await registration.start("reload");
    await pending;

    expect(cancelled).toBe(true);
    expect(replacement.generation).toBe(2);
  });

  it("cancels a live tool during shutdown and honors an execution abort", async () => {
    const registration = createInteractiveToolRegistration();
    await registration.start("live");
    const controller = new AbortController();
    const pending = registration.run(
      "agent",
      async (signal) =>
        new Promise<boolean>((resolve) =>
          signal.addEventListener("abort", () => resolve(signal.aborted), { once: true }),
        ),
      controller.signal,
    );
    controller.abort();

    expect(await pending).toBe(true);
    const receipt = await registration.shutdown();
    expect(receipt?.cancelled.tool).toBe(0);
  });

  it("forwards an execution abort to the ask overlay through the package adapter", async () => {
    const registration = createInteractiveToolRegistration();
    await registration.start("live");
    const controller = new AbortController();
    let receivedAbort = false;
    const adapter = createAskUserToolAdapter({
      transactions: registration,
      runOverlay: async (_ctx, _questions, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            "abort",
            () => {
              receivedAbort = signal.aborted;
              resolve({ cancelled: true });
            },
            { once: true },
          );
        }),
    });

    const pending = adapter.runOverlay({} as never, [], controller.signal);
    controller.abort();

    expect(await pending).toEqual({ cancelled: true });
    expect(receivedAbort).toBe(true);
  });

  it("rejects a pre-aborted ask call before headless default selection", async () => {
    const controller = new AbortController();
    controller.abort();
    const definition = createAskUserToolDefinition({
      runOverlay: async () => ({ cancelled: true }),
    });

    const result = await definition.execute(
      "call",
      {
        questions: [
          {
            question: "Proceed?",
            header: "Proceed",
            options: [
              { label: "yes", description: "continue" },
              { label: "no", description: "stop" },
            ],
          },
        ],
      },
      controller.signal,
      () => {},
      { hasUI: false } as never,
    );

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "ask_user request cancelled" }],
    });
  });

  it("rejects a dialog answer that arrives after execution cancellation", async () => {
    const controller = new AbortController();
    const definition = createAskUserToolDefinition({
      runOverlay: async () => ({ cancelled: true }),
    });

    const result = await definition.execute(
      "call",
      {
        questions: [
          {
            question: "Proceed?",
            header: "Proceed",
            options: [
              { label: "yes", description: "continue" },
              { label: "no", description: "stop" },
            ],
          },
        ],
      },
      controller.signal,
      () => {},
      {
        hasUI: true,
        mode: "rpc",
        ui: {
          select: async () => {
            controller.abort();
            return "yes — continue";
          },
        },
      } as never,
    );

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "ask_user request cancelled" }],
    });
  });

  it("passes execution cancellation to a live dialog", async () => {
    const controller = new AbortController();
    const definition = createAskUserToolDefinition({
      runOverlay: async () => ({ cancelled: true }),
    });
    let receivedSignal: AbortSignal | undefined;

    const pending = definition.execute(
      "call",
      {
        questions: [
          {
            question: "Proceed?",
            header: "Proceed",
            options: [
              { label: "yes", description: "continue" },
              { label: "no", description: "stop" },
            ],
          },
        ],
      },
      controller.signal,
      () => {},
      {
        hasUI: true,
        mode: "rpc",
        ui: {
          select: async (
            _title: string,
            _options: string[],
            options?: ExtensionUIDialogOptions,
          ) => {
            receivedSignal = options?.signal;
            return await new Promise<string | undefined>((resolve) => {
              options?.signal?.addEventListener("abort", () => resolve(undefined), { once: true });
            });
          },
        },
      } as never,
    );
    controller.abort();

    expect(await pending).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "ask_user request cancelled" }],
    });
    expect(receivedSignal).toBe(controller.signal);
  });
});

describe("createSubagentToolDefinition", () => {
  it("keeps the agent schema and routes execution through its adapter", async () => {
    const controller = new AbortController();
    const context = {} as never;
    let receivedSignal: AbortSignal | undefined;
    const definition = createSubagentToolDefinition({
      catalog: " Agents: reviewer — Reviews diffs.",
      async execute(params, receivedContext, signal) {
        expect(receivedContext).toBe(context);
        receivedSignal = signal;
        return {
          content: [{ type: "text", text: params.op }],
          details: { op: params.op },
        };
      },
    });

    expect(definition.name).toBe("agent");
    expect(definition.description).toContain("Agents: reviewer — Reviews diffs.");
    expect(definition.description).toContain("cancel id aborts one (settles canceled");
    expect(definition.description).not.toContain("cancel id aborts one (settles failed");
    expect(definition.parameters.properties.op.anyOf).toHaveLength(10);
    const result = await definition.execute(
      "call",
      { op: "list" },
      controller.signal,
      () => {},
      context,
    );
    const [content] = result.content;
    if (!content || content.type !== "text") {
      throw new Error("expected text content");
    }
    expect(content.text).toBe("list");
    expect(receivedSignal).toBe(controller.signal);
  });
});
