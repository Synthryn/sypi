import { describe, expect, it } from "vitest";
import { afterAdoption } from "../../../../../apps/sypi/src/runtime/adoption-gate.ts";
import { adoptSession, showStandIn } from "../../../../../apps/sypi/src/runtime/pending.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { lateRuntime } from "../../testing/late-session.ts";

describe("a prompt typed while the runtime starts", () => {
  it("is sent only after the launch's session is on screen", async () => {
    const client = createClientStore();
    showStandIn(client, undefined);
    const runtime = lateRuntime("/w");
    const control = afterAdoption(runtime.switched.control, client, runtime.ready);
    const sent = control.send("first");
    await runtime.attach();
    await Promise.resolve();
    expect(runtime.sent).toEqual([]);
    adoptSession(client, "continued-session", []);
    await expect(sent).resolves.toEqual({ ok: true });
    expect(runtime.sent).toEqual(["first"]);
  });

  it("is refused, not left hanging, when the runtime fails to start", async () => {
    const client = createClientStore();
    showStandIn(client, undefined);
    const runtime = lateRuntime("/w");
    const sent = afterAdoption(runtime.switched.control, client, runtime.ready).send("first");
    runtime.fail(new Error("no runtime"));
    await expect(sent).resolves.toMatchObject({ ok: false });
  });
});
