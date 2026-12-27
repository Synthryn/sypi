import { describe, expect, it } from "vitest";
import { runAdmittedAcpTurn } from "../../../../packages/runtime/src/agent/acp-turn.ts";
import { bindRequestTransforms } from "../../../../packages/runtime/src/plugins/request-transforms.ts";
import { fixture } from "../plugins/request-transforms.fixture.ts";
import { chunk, commands, frame, selection, setup } from "./acp-turn.fixture.ts";

describe("a turn on the provider's own agent", () => {
  it("streams the reply and mirrors the agent's edit with its diff and its command, settled at the message end", async () => {
    const box = await setup({
      steps: [
        chunk("agent_thought_chunk", "I should change line two, then check it. ".repeat(4)),
        chunk("agent_message_chunk", "Changing it. "),
        {
          ask: {
            name: "permission",
            method: "session/request_permission",
            params: {
              toolCall: {
                toolCallId: "permission-1",
                kind: "edit",
                title: "Edit notes.txt",
                content: [
                  { type: "diff", path: "notes.txt", oldText: "one\ntwo\n", newText: "one\n2\n" },
                ],
              },
              options: [
                { optionId: "yes", name: "Allow", kind: "allow_once" },
                { optionId: "no", name: "Reject", kind: "reject_once" },
              ],
            },
          },
        },
        // Executed under another call id, with no diff and no closing frame: only the message end settles it.
        frame("tool_call", {
          toolCallId: "run-1",
          kind: "edit",
          title: "Edit notes.txt",
          status: "in_progress",
          locations: [{ path: "notes.txt" }],
        }),
        frame("tool_call", {
          toolCallId: "run-2",
          kind: "execute",
          title: "Run cat notes.txt",
          status: "completed",
          rawInput: { command: "cat notes.txt" },
          rawOutput: { output: "one\n2\n", exitCode: 0 },
        }),
        chunk("agent_message_chunk", "Done. "),
      ],
    });
    const { executor, asked } = commands(true);
    const progress: string[] = [];
    const turn = await runAdmittedAcpTurn({
      admitted: box.admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
      commandExecutor: executor,
      onProgress: (text) => void progress.push(text),
    });
    box.agent.closeAll();

    expect(turn.status).toBe("completed");
    if (turn.status !== "completed") return;
    expect(turn.text.startsWith("Changing it. Done. RESULTS")).toBe(true);
    expect(progress[0]).toBe("Changing it. ");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ argv: ["edit", "notes.txt"], cwd: "." });
    expect(asked[0]?.executable).toMatch(/1\.0\.0[\\/]agent(\.exe)?$/u);
    expect(turn.text).toContain('"optionId":"yes"');

    const submission = await box.journal.readSubmission(box.admitted.admission.scope);
    const effects = submission?.effects ?? [];
    expect(effects.map((effect) => [effect.effectId, effect.outcome])).toEqual([
      ["acp-card-1", "completed"],
      ["acp-card-2", "completed"],
    ]);
    const [edit, command] = await Promise.all(
      effects.map(
        (effect) => box.admitted.tools.originals?.read(effect) ?? Promise.resolve(undefined),
      ),
    );
    expect(edit).toMatchObject({
      operation: { kind: "provider-action", tool: "edit", target: "notes.txt" },
      result: {
        status: "completed",
        added: 1,
        removed: 1,
        diff: "--- notes.txt\n+++ notes.txt\n@@ -2,1 +2,1 @@\n-two\n+2",
      },
    });
    expect(command).toMatchObject({
      operation: { kind: "provider-action", tool: "command", target: "cat notes.txt" },
      result: { status: "completed", output: "one\n2\n", exitCode: 0 },
    });

    const kinds = box.events.map(
      (event) => `${event.kind}:${"callId" in event ? event.callId : ""}`,
    );
    expect(kinds.filter((kind) => kind.startsWith("tool.started"))).toEqual([
      "tool.started:acp-card-1",
      "tool.started:acp-card-2",
    ]);
    expect(kinds.filter((kind) => kind.startsWith("tool.finished")).toSorted()).toEqual([
      "tool.finished:acp-card-1",
      "tool.finished:acp-card-2",
    ]);
    expect(
      box.events.some((event) => event.kind === "run.intent" && event.callId === "acp-thinking"),
    ).toBe(true);
  });

  it("tells the agent no when the approval mode refuses, and mirrors nothing it never ran", async () => {
    const box = await setup({
      steps: [
        {
          ask: {
            name: "permission",
            method: "session/request_permission",
            params: {
              toolCall: {
                toolCallId: "p1",
                kind: "execute",
                title: "Run rm -rf build",
                rawInput: { command: "rm -rf build" },
              },
              options: [
                { optionId: "yes", name: "Allow", kind: "allow_once" },
                { optionId: "no", name: "Reject", kind: "reject_once" },
              ],
            },
          },
        },
      ],
    });
    const { executor, asked } = commands(false);
    const turn = await runAdmittedAcpTurn({
      admitted: box.admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
      commandExecutor: executor,
    });
    box.agent.closeAll();
    expect(turn.status === "completed" && turn.text.includes('"optionId":"no"')).toBe(true);
    expect(asked[0]).toMatchObject({ argv: ["-c", "rm -rf build"] });
    expect((await box.journal.readSubmission(box.admitted.admission.scope))?.effects).toEqual([]);
  });

  it("never lets the agent act when the run has no approval path at all", async () => {
    const box = await setup({
      steps: [
        {
          ask: {
            name: "permission",
            method: "session/request_permission",
            params: {
              toolCall: { toolCallId: "p1", kind: "edit", title: "Edit" },
              options: [
                { optionId: "yes", name: "Allow", kind: "allow_once" },
                { optionId: "no", name: "Reject", kind: "reject_once" },
              ],
            },
          },
        },
      ],
    });
    const turn = await runAdmittedAcpTurn({
      admitted: box.admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
    });
    box.agent.closeAll();
    expect(turn.status === "completed" && turn.text.includes('"optionId":"no"')).toBe(true);
  });

  it.each([
    {
      hook: "refuses commands",
      refuses: "command",
      status: "provider-failed",
      started: false,
      failures: ["Google Antigravity was not started. Plan mode: Finish the plan first."],
    },
    {
      hook: "refuses only edits",
      refuses: "file-edit",
      status: "completed",
      started: true,
      failures: [],
    },
  ])("starts the agent only as a command the tool hooks allow: $hook", async (expected) => {
    const { admitted: hooked, dispatcher } = fixture([
      {
        id: "plan",
        phase: "tool.before_effect",
        displayName: "Plan mode",
        handle: (input) =>
          (input["tool"] as { kind: string }).kind === expected.refuses
            ? { status: "refused", reason: "policy", message: "Finish the plan first." }
            : { status: "unchanged" },
      },
    ]);
    const box = await setup({ steps: [chunk("agent_message_chunk", "Edited it.")] });
    if (hooked.customization === undefined) throw new Error("the fixture binds no plugin");
    const admitted = { ...box.admitted, customization: hooked.customization };
    bindRequestTransforms(admitted, dispatcher);
    const progress: string[] = [];
    const failures: string[] = [];
    const turn = await runAdmittedAcpTurn({
      admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
      onProgress: (text) => void progress.push(text),
      onFailure: (_failure, detail) => void failures.push(detail),
    });
    box.agent.closeAll();
    expect({ status: turn.status, started: progress.length > 0, failures }).toEqual({
      status: expected.status,
      started: expected.started,
      failures: expected.failures,
    });
  });
});
