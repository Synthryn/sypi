import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { INTERFACE_CLIENT_PREFIX } from "../../../../packages/protocol/src/private-stream.ts";
import { gate } from "../sessions/child-work.fixture.ts";
import { withFolders, type Window } from "./folder-runs.fixture.ts";

async function state(window: Window, text: string): Promise<unknown> {
  const snapshot = await window.rpc("client.queue.snapshot");
  return (snapshot["rows"] as ControlObject[]).find((row) => row["text"] === text)?.["state"];
}

it("a person's queued message waits while no window is attached; a script's goes on", async () => {
  await withFolders(async (f) => {
    const person = `${INTERFACE_CLIENT_PREFIX}person`;
    const first = await f.window(person, f.folders.a);
    const script = await f.window("script", f.folders.b);
    const model = gate<void>();
    f.model.until = model.promise;
    await first.submit("attach: running");
    await eventually(() => expect(f.model.asked).toBe(1));
    await first.submit("attach: person's next");
    await script.submit("attach: script's next");
    await first.close();
    model.resolve();
    f.model.until = undefined;
    await eventually(async () =>
      expect(await state(script, "attach: script's next")).toBe("completed"),
    );
    expect(f.requests.join()).not.toContain("person's next");
    const back = await f.window(person, f.folders.a);
    await eventually(async () =>
      expect(await state(back, "attach: person's next")).toBe("completed"),
    );
  });
});
