import { describe, expect, it } from "vitest";
import { printOnExitFeature } from "../../../../../apps/sypi/src/features/print-on-exit/index.ts";
import { mountFeature } from "../testing.tsx";

const S = "s1";

async function exitWith(settings: Record<string, Record<string, unknown>>, interactive = true) {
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
  m.client.switchSession(S);
  await m.settle();
  await m.view.unmount();
  close?.();
  return written.join("");
}

describe("ui.printOnExit", () => {
  it("prints your messages, the replies and the tool calls when the app closes", async () => {
    const out = await exitWith({ ui: { printOnExit: true } });
    expect(out).toContain("> fix it\n> please\n\nDone.\n* edit\n");
  });

  it("prints nothing when off, or when output is not a terminal", async () => {
    expect(await exitWith({})).toBe("");
    expect(await exitWith({ ui: { printOnExit: true } }, false)).toBe("");
  });
});
