import { expect, it } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { fixtureSession } from "../../../../apps/sypi/src/runtime/fixture.ts";

const until = async (check: () => boolean): Promise<void> => {
  for (let waited = 0; !check() && waited < 4000; waited += 10) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

it("stopping a fixture run ends it as cancelled in the store, and a prompt is refused", async () => {
  const client = createClientStore({ frameMs: 1 });
  const session = fixtureSession("answer", "/work", client);
  try {
    await until(() => Object.values(client.get().entities.runs).length > 0);
    expect(Object.values(client.get().entities.runs).map((run) => run.status)).toEqual(["running"]);
    expect(await session.control.send("hi")).toMatchObject({ ok: false });
    expect(await session.control.stop()).toEqual({ ok: true });
    await until(() =>
      Object.values(client.get().entities.runs).every((run) => run.status !== "running"),
    );
    expect(Object.values(client.get().entities.runs).map((run) => run.status)).toEqual([
      "cancelled",
    ]);
  } finally {
    await session.close();
    client.dispose();
  }
});
