import { afterEach, describe, expect, it } from "vitest";
import { Type } from "typebox";
import { createDefaultSubagentToolAdapter } from "../src/core/subagent-default-adapter.ts";
import { createHarness, type Harness } from "./suite/harness.ts";

function answerDetails(details: unknown): Readonly<Record<string, string>> | undefined {
  if (typeof details !== "object" || details === null || !("answers" in details)) return undefined;
  const answers = details.answers;
  if (typeof answers !== "object" || answers === null) return undefined;
  return Object.fromEntries(
    Object.entries(answers).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

describe("AgentSession package subagent registration", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("registers and executes the built-in agent tool without an extension", async () => {
    const calls: string[] = [];
    harness = await createHarness({
      subagentToolAdapter: {
        catalog: " Agents: reviewer — Reviews diffs.",
        async execute(params, _ctx, signal) {
          calls.push(`${params.op}:${String(signal?.aborted)}`);
          return {
            content: [{ type: "text", text: "no active agents" }],
            details: { op: params.op, count: 0 },
          };
        },
      },
    });

    expect(harness.session.getActiveToolNames()).toContain("agent");
    const definition = harness.session.getToolDefinition("agent");
    expect(definition?.description).toContain("Agents: reviewer — Reviews diffs.");
    const result = await definition?.execute(
      "call",
      { op: "list" },
      undefined,
      () => {},
      {} as never,
    );

    expect(result?.content).toEqual([{ type: "text", text: "no active agents" }]);
    expect(calls).toEqual(["list:undefined"]);
  });

  it("runs the package child-manager adapter without an extension loader", async () => {
    harness = await createHarness({ subagentToolAdapter: createDefaultSubagentToolAdapter() });

    const definition = harness.session.getToolDefinition("agent");
    const result = await definition?.execute("call", { op: "list" }, undefined, () => {}, {
      cwd: harness.tempDir,
      isProjectTrusted: () => false,
    } as never);

    expect(harness.session.getActiveToolNames()).toContain("agent");
    expect(result?.content).toEqual([{ type: "text", text: "no active agents" }]);
  });

  it("keeps the package agent tool after an extension-free reload", async () => {
    harness = await createHarness({
      subagentToolAdapter: {
        async execute(params) {
          return {
            content: [{ type: "text", text: params.op }],
            details: { op: params.op },
          };
        },
      },
    });

    await harness.session.reload();

    expect(harness.session.getActiveToolNames()).toContain("agent");
    expect(harness.session.getToolDefinition("agent")?.name).toBe("agent");
  });

  it("registers and executes the package ask tool without an extension", async () => {
    const calls: string[] = [];
    harness = await createHarness({
      askUserToolAdapter: {
        async runOverlay(_ctx, questions, signal) {
          calls.push(`${questions.length}:${signal.aborted}`);
          return {
            cancelled: false,
            answers: { [questions[0]?.question ?? ""]: "yes" },
            notes: {},
          };
        },
      },
    });

    const definition = harness.session.getToolDefinition("ask_user");
    expect(harness.session.getActiveToolNames()).toContain("ask_user");
    const result = await definition?.execute(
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
      undefined,
      () => {},
      { hasUI: true, mode: "tui" } as never,
    );

    expect(answerDetails(result?.details)).toEqual({ "Proceed?": "yes" });
    expect(calls).toEqual(["1:false"]);
  });

  it("keeps the package ask tool after an extension-free reload", async () => {
    harness = await createHarness({
      askUserToolAdapter: {
        async runOverlay() {
          return { cancelled: true };
        },
      },
    });

    await harness.session.reload();

    expect(harness.session.getActiveToolNames()).toContain("ask_user");
    expect(harness.session.getToolDefinition("ask_user")?.name).toBe("ask_user");
  });

  it("keeps the package ask owner when a transitional extension registers the same name", async () => {
    const calls: string[] = [];
    harness = await createHarness({
      askUserToolAdapter: {
        async runOverlay(_ctx, questions) {
          calls.push(`package:${questions.length}`);
          return {
            cancelled: false,
            answers: { [questions[0]?.question ?? ""]: "yes" },
            notes: {},
          };
        },
      },
      extensionFactories: [
        (api) => {
          api.registerTool({
            name: "ask_user",
            label: "Legacy Ask",
            description: "legacy ask owner",
            parameters: Type.Object({}),
            execute: async () => ({
              content: [{ type: "text" as const, text: "extension" }],
              details: undefined,
            }),
          });
        },
      ],
    });

    const definition = harness.session.getToolDefinition("ask_user");
    expect(definition?.label).toBe("Ask User");
    const result = await definition?.execute(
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
      undefined,
      () => {},
      { hasUI: true, mode: "tui" } as never,
    );

    expect(answerDetails(result?.details)).toEqual({ "Proceed?": "yes" });
    expect(calls).toEqual(["package:1"]);
  });
});
