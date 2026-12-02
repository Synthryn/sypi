import { expect, it } from "vitest";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { capturedMessages, rank } from "../../../../../apps/sypi/src/features/palette/scopes.ts";

it("captured messages follow the session as it grows and as the active session changes", () => {
  const client = createClientStore({ schedule: () => () => undefined });
  const say = (sessionId: string, id: string, text: string, seq: number) =>
    client.push(
      { sessionId, seq, type: "message.started", messageId: id, role: "assistant" },
      { sessionId, seq: seq + 1, type: "block.delta", messageId: id, blockId: `${id}-b`, text },
    );
  client.switchSession("a");
  say("a", "m1", "First Answer", 1);
  client.flush();
  expect(capturedMessages(client.get()).map((m) => m.lower)).toEqual(["first answer"]);
  say("a", "m2", "Second", 3);
  client.flush();
  expect(capturedMessages(client.get()).map((m) => m.id)).toEqual(["m2", "m1"]);
  say("b", "m3", "Other session", 1);
  client.flush();
  expect(capturedMessages(client.get()).map((m) => m.id)).toEqual(["m2", "m1"]);
  client.switchSession("b");
  expect(capturedMessages(client.get()).map((m) => m.id)).toEqual(["m3"]);
});

it("ranks a word that starts with the query above the query inside a word or spread out", () => {
  const items = [
    { label: "Collapse or expand the current todo phase" },
    { label: "Open context menu" },
    { label: "Manage extensions" },
    { label: "Extensions" },
  ];
  expect(rank(items, "Extens").map((item) => item.label)).toEqual([
    "Extensions",
    "Manage extensions",
    "Collapse or expand the current todo phase",
  ]);
  expect(rank(items, "ext").map((item) => item.label)).toEqual([
    "Extensions",
    "Manage extensions",
    "Open context menu",
    "Collapse or expand the current todo phase",
  ]);
});

it("finds a word start after non-ASCII letters and astral symbols, and not inside a word", () => {
  const items = [{ label: "naïvextend" }, { label: "😀extend" }, { label: "été extend" }];
  expect(rank(items, "extend").map((item) => item.label)).toEqual([
    "😀extend",
    "été extend",
    "naïvextend",
  ]);
});
