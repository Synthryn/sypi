import { expect, it } from "vitest";
import { createClientStore } from "../../state/client-store.ts";
import { capturedMessages } from "./scopes.ts";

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
