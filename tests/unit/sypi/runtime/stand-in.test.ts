import { expect, it } from "vitest";
import {
  adoptSession,
  CONNECTING_SESSION,
  showStandIn,
} from "../../../../apps/sypi/src/runtime/pending.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";

it("says a session is opening while --continue loads, and leaves no row behind", () => {
  const client = createClientStore();
  showStandIn(client, { kind: "last" });
  const stand = client.get().entities.sessions[CONNECTING_SESSION];
  expect(client.get().activeSessionId).toBe(CONNECTING_SESSION);
  expect(stand?.title).toBe("Opening session ...");
  // A message in the transcript, so the welcome of an empty session is not drawn.
  expect(stand?.messageIds).toHaveLength(1);

  adoptSession(client, "s", []);
  expect(client.get().activeSessionId).toBe("s");
  expect(client.get().entities.sessions[CONNECTING_SESSION]).toBeUndefined();
});

it("leaves an ordinary launch and the --resume picker on a plain new session", () => {
  for (const resume of [undefined, { kind: "pick" } as const]) {
    const client = createClientStore();
    showStandIn(client, resume);
    expect(client.get().entities.sessions[CONNECTING_SESSION]).toBeUndefined();
  }
});
