import { describe, expect, it } from "vitest";
import {
  CHILD_MESSAGE,
  PERM_REQUEST,
  parseChildControl,
  parseMessageReply,
} from "../src/core/subagent-channel.ts";
import { createQuestionChannel } from "../src/core/subagent-question.ts";
import { AgentManager, type ManagerDeps } from "../src/core/subagent-manager.ts";
import type { SubagentAgentDef } from "../src/core/subagent-facade.ts";

const DEF: SubagentAgentDef = { name: "worker", description: "", prompt: "work" };

function managerDeps(onControl: NonNullable<ManagerDeps["launch"]>): ManagerDeps {
  return {
    repoRoot: "/repo",
    worktreeRoot: "/worktrees",
    git: async (): Promise<void> => {},
    launch: onControl,
    summarize: async (): Promise<string> => "working",
    now: (): number => 1,
    idFor: (ordinal): string => `agent-${ordinal + 1}`,
    onChange: (): void => {},
  };
}

describe("package subagent channel", () => {
  it("accepts only typed child control envelopes", () => {
    expect(
      parseChildControl(JSON.stringify({ type: PERM_REQUEST, id: "p1", query: { tool: "bash" } })),
    ).toEqual({
      type: PERM_REQUEST,
      id: "p1",
      query: { tool: "bash" },
    });
    expect(
      parseChildControl(
        JSON.stringify({ type: CHILD_MESSAGE, id: "m1", kind: "progress", text: "reading" }),
      ),
    ).toBeDefined();
    expect(parseChildControl('{"type":"sypi.msg","id":1}')).toBeUndefined();
  });

  it("fails an invalid reply closed", () => {
    expect(parseMessageReply('{"type":"sypi.msg.reply","id":"a"}')).toBeUndefined();
  });

  it("writes a typed question and resolves its matching reply", async () => {
    let line = "";
    const channel = createQuestionChannel({
      replyDir: "/unused",
      write: (next): void => {
        line = next;
      },
      timeoutMs: 100,
      readReply: (): string =>
        JSON.stringify({ type: "sypi.msg.reply", id: "ask-1", answer: "yes" }),
      scheduleDeadline: (): (() => void) => (): void => {},
      schedulePoll: (check): (() => void) => {
        check();
        return (): void => {};
      },
    });
    await expect(channel.ask("continue?")).resolves.toEqual({ resolved: true, answer: "yes" });
    expect(JSON.parse(line)).toMatchObject({
      type: CHILD_MESSAGE,
      kind: "question",
      text: "continue?",
    });
  });

  it("routes a child control through the package manager", async () => {
    let receive:
      | ((message: {
          readonly type: "sypi.msg";
          readonly id: string;
          readonly kind: "progress";
          readonly text: string;
        }) => void)
      | undefined;
    const manager = new AgentManager(
      managerDeps((_record, _def, _tail, onControl) => {
        receive = onControl as typeof receive;
        return { wait: new Promise<{ ok: boolean }>(() => {}), cancel: (): void => {} };
      }),
    );
    const record = await manager.spawn(DEF, "inspect");
    receive?.({ type: CHILD_MESSAGE, id: "m1", kind: "progress", text: "inspecting" });
    await Promise.resolve();
    expect(manager.status(record.id)?.summary).toBe("inspecting");
  });
});
