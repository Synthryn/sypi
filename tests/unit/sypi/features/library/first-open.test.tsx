import { afterEach, expect, it } from "vitest";
import { FakeLibrary, fixture, mountLibrary, unmountLibraries } from "./harness.tsx";

afterEach(unmountLibraries);

it("a first open selects the latest session, not a pinned older one", async () => {
  const sessions = fixture(3).map((session) => ({ ...session, pinned: session.id === "s001" }));
  const m = await mountLibrary(new FakeLibrary(sessions));
  await m.open();
  await m.keys("{Enter}");
  expect(m.client.get().activeSessionId).toBe("s003");
});
