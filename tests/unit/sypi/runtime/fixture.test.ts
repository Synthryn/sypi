import { expect, it, vi } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { fixtureSession } from "../../../../apps/sypi/src/runtime/fixture.ts";

it("stopping a fixture run ends it as cancelled in the store, and a prompt is refused", async () => {
  const client = createClientStore({ frameMs: 1 });
  const session = fixtureSession("answer", "/work", client);
  const statuses = () => Object.values(client.get().entities.runs).map((run) => run.status);
  try {
    await vi.waitFor(() => expect(statuses()).toEqual(["running"]), { timeout: 4000 });
    expect(await session.control.send("hi")).toMatchObject({ ok: false });
    expect(await session.control.stop()).toEqual({ ok: true });
    await vi.waitFor(() => expect(statuses()).toEqual(["cancelled"]), { timeout: 4000 });
  } finally {
    await session.close();
    client.dispose();
  }
});
