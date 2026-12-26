import { describe, expect, it } from "vitest";
import { printOnExitFeature } from "../../../../../apps/sypi/src/features/print-on-exit/index.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { mountFeature } from "../testing.tsx";

const S = "s1";

async function exitWith(
  settings: Record<string, Record<string, unknown>>,
  interactive = true,
  more: readonly UiEvent[] = [],
) {
  const written: string[] = [];
  const inner = printOnExitFeature({
    write: (text) => written.push(text),
    interactive: () => interactive,
  });
  let close: (() => void) | undefined;
  const m = await mountFeature(
    {
      id: "capture",
      install: (context) => {
        close = inner.install(context);
        return () => undefined;
      },
    },
    [],
    { settings },
  );
  m.emit(
    { sessionId: S, seq: 1, type: "session.opened", title: "T" },
    { sessionId: S, seq: 2, type: "message.started", messageId: "u", role: "user" },
    {
      sessionId: S,
      seq: 3,
      type: "block.delta",
      messageId: "u",
      blockId: "ub",
      text: "fix it\nplease",
    },
    { sessionId: S, seq: 4, type: "message.started", messageId: "a", role: "assistant" },
    { sessionId: S, seq: 5, type: "block.delta", messageId: "a", blockId: "ab", text: "Done." },
    {
      sessionId: S,
      seq: 6,
      type: "toolcall.started",
      messageId: "a",
      toolCallId: "t",
      name: "edit",
      input: "{}",
    },
  );
  m.emit(...more);
  m.client.switchSession(S);
  await m.settle();
  await m.view.unmount();
  close?.();
  return written.join("");
}

describe("ui.printOnExit", () => {
  it("prints your messages, the replies and the tool calls when the app closes", async () => {
    const out = await exitWith({});
    expect(out).toContain("> fix it\n> please\n\nDone.\n* edit\n");
  });

  it("prints nothing when off, or when output is not a terminal", async () => {
    expect(await exitWith({ ui: { printOnExit: false } })).toBe("");
    expect(await exitWith({ ui: { printOnExit: true } }, false)).toBe("");
  });

  it("prints nothing for a private session", async () => {
    expect(await exitWith({ session: { private: true } })).toBe("");
  });

  it("keeps the last turns of a long session and says how to get the rest", async () => {
    const later = Array.from({ length: 11 }, (_, turn): UiEvent[] => [
      {
        sessionId: S,
        seq: 10 + turn * 2,
        type: "message.started",
        messageId: `u${turn}`,
        role: "user",
      },
      {
        sessionId: S,
        seq: 11 + turn * 2,
        type: "block.delta",
        messageId: `u${turn}`,
        blockId: `ub${turn}`,
        text: `question ${turn}.`,
      },
    ]).flat();
    const out = await exitWith({}, true, later);
    expect(out).toContain(
      "(2 earlier turns not shown; sypi --continue=s1 opens the whole conversation)\n\n> question 1.",
    );
    expect(out).toContain("> question 10.");
    expect(out).not.toContain("question 0.");
    expect(out).not.toContain("Done.");
  });
});
