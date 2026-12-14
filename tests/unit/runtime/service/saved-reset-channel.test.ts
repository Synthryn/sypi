import { expect, it, vi } from "vitest";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type * as RouterModule from "../../../../packages/runtime/src/service/application/dispatch/router.ts";
import { channelJourney, modelReply } from "../../../helpers/channel-journey.ts";
import { REFUSED, RESET, seam } from "../../../helpers/reset-probe.ts";
import { saveOAuthAccount, stubResetEndpoints } from "../../../helpers/reset-reentry.ts";

vi.mock("../../../../packages/runtime/src/service/application/dispatch/router.ts", async (load) =>
  (await import("../../../helpers/reset-probe.ts")).probedRouter(await load<typeof RouterModule>()),
);

// A real channel package process receives a listed sender's message from a fake chat server.
it("a routed channel message cannot spend a saved reset, though a person's submit can", async () => {
  stubResetEndpoints();
  const j = await channelJourney({ respond: () => modelReply({ type: "text", text: "Done." }) });
  try {
    if (!seam.ctx) throw new Error("the router was not installed");
    saveOAuthAccount(seam.ctx);
    // The person's own submit through their window: allowed to spend.
    const opened = parseRpcEnvelope(
      await j.client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
    );
    const snapshot = ("result" in opened ? opened.result : {}) as ControlObject;
    await j.client.sendFrame(
      encodeRpcRequest("client.session.submit", "person", {
        sequenceId: "person",
        payload: { text: "hello" },
        selectionRevision: snapshot["selectionRevision"] as string,
      }),
    );

    await j.server.next((frame) => frame["kind"] === "hello");
    j.server.push({ kind: "inbound", sender: "U1", conversation: "D1", text: "spend it" });
    await j.server.next((frame) => frame["kind"] === "reply");

    const submits = seam.probes.filter((probe) => probe.method === "client.session.submit");
    expect(submits.map((probe) => probe.reentry)).toEqual([undefined, true]);
    expect(submits[0]?.reply).toMatchObject(RESET);
    expect(submits[1]?.connectionId).toMatch(/^channel-runtime:/);
    // A channel window is made a controlling user for the probe, so only the marker can refuse it.
    expect(submits[1]?.armed).toBe(true);
    expect(submits[1]?.reply).toMatchObject(REFUSED);
  } finally {
    await j.close();
    vi.unstubAllGlobals();
  }
}, 30_000);
