import { describe, expect, it } from "vitest";
import {
  ROOM,
  connect,
  dispatch,
  dm,
  mention,
  offer,
  posts,
  press,
  refused,
  startRig,
} from "./rig.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

describe("approvals from Discord", () => {
  it("posts Approve and Deny buttons, and a press from the approver settles the approval once", async () => {
    const r = await startRig();
    await connect(r);
    const card = await offer(r, "create notes.md");
    expect(card.content).toContain("create notes.md");
    const buttons = card.components?.[0]?.components ?? [];
    expect(buttons.map((b) => b.label)).toEqual(["Approve", "Deny"]);
    const id = buttons[0]?.custom_id ?? "";
    expect(id).toMatch(/^sypi_approve:a1:/u);
    press(r, "222", id);
    await eventually(() => expect(refused(r) === 1).toBe(true));
    expect(r.decisions).toEqual([]);
    press(r, "111", id);
    await eventually(() => expect(r.decisions.length === 1).toBe(true));
    expect(r.decisions).toEqual([["a1", "approve"]]);
    // Discord is told the press arrived.
    await eventually(() =>
      expect(r.h.calls("POST /interactions/i1/tok/callback").length >= 1).toBe(true),
    );
    expect(r.h.calls("POST /interactions/i1/tok/callback")[0]?.body).toEqual({ type: 6 });
    press(r, "111", id);
    await eventually(() => expect(refused(r) === 2).toBe(true));
    expect(r.decisions).toHaveLength(1);
    r.finish?.();
  });

  it("a forged value, a wrong button or a malformed press settles nothing", async () => {
    const r = await startRig();
    await connect(r);
    const card = await offer(r, "create notes.md");
    expect(card.components).toBeDefined();
    press(r, "111", "sypi_approve:a1:guess");
    press(r, "111", "other_button:a1:guess");
    press(r, "111", "sypi_approve");
    r.server.push(dispatch("INTERACTION_CREATE", { type: 2, id: "i1", token: "tok" }));
    // A non-approver press sent last: once it is refused too, every frame above has been handled.
    press(r, "222", card.components?.[0]?.components[0]?.custom_id ?? "");
    await eventually(() => expect(refused(r) === 2).toBe(true));
    expect(r.decisions).toEqual([]);
    r.finish?.();
  });

  it("settles a reply word sent as a reply in a server, and only from the offer's own channel", async () => {
    const r = await startRig();
    await connect(r);
    r.hold = true;
    r.server.push(mention("111", "write the file", { id: "m-ask" }));
    await eventually(() => expect(r.delivered.length >= 1).toBe(true));
    r.hub.offerApproval({ submissionId: "s1", approvalId: "a1", summary: "create notes.md" });
    await eventually(() => expect(posts(r, ROOM).length >= 1).toBe(true));
    const nonce = /approve (\S+)`/u.exec(String(posts(r, ROOM)[0]?.body["content"]))?.[1] ?? "";
    expect(nonce).not.toBe("");
    // Another channel's message with the code settles nothing.
    r.server.push(
      mention("111", `approve ${nonce}`, { id: "m-else", channel_id: "400000000000000077" }),
    );
    // Delivered as an ordinary message: the hub handled it and took it for no answer.
    await eventually(() => expect(r.delivered.length === 2).toBe(true));
    expect(r.decisions).toEqual([]);
    r.server.push(mention("111", `approve ${nonce}`, { id: "m-reply", type: 19 }));
    await eventually(() => expect(r.decisions.length === 1).toBe(true));
    expect(r.decisions).toEqual([["a1", "approve"]]);
    r.finish?.();
  });

  it("a press shows the counted-press mark only for an approver", async () => {
    const r = await startRig();
    await connect(r);
    const card = await offer(r, "create notes.md");
    const id = card.components?.[0]?.components[0]?.custom_id ?? "";
    press(r, "222", id);
    await eventually(() => expect(refused(r) === 1).toBe(true));
    // The approver's later press is marked; a mark for the first one would have come before it.
    press(r, "111", id);
    await eventually(() =>
      expect(r.h.calls("POST /interactions/i1/tok/callback").length >= 1).toBe(true),
    );
    expect(r.h.calls("POST /interactions/i1/tok/callback")).toHaveLength(1);
    r.finish?.();
  });

  it.each(["```", "`````", "``````", "`".repeat(9)])(
    "an approval summary with %s inside keeps exactly one opening and one closing fence",
    async (run) => {
      const r = await startRig();
      await connect(r);
      const card = await offer(r, `ls ${run}||boom||${run}`);
      expect(card.content.match(/```/gu)).toHaveLength(2);
      r.finish?.();
    },
  );

  it("takes where a press came from from Discord, not from the button", async () => {
    const r = await startRig();
    await connect(r);
    const card = await offer(r, "create notes.md");
    const id = card.components?.[0]?.components[0]?.custom_id ?? "";
    press(r, "111", id, { channel: "400000000000000077" });
    press(r, "111", id, { reference: "m-9" });
    await eventually(() => expect(refused(r) === 2).toBe(true));
    expect(r.decisions).toEqual([]);
    r.finish?.();
  });

  it("settles an approval from a reply word that quotes the code, once", async () => {
    const r = await startRig();
    await connect(r);
    const card = await offer(r, "create notes.md");
    const nonce = /approve (\S+)`/u.exec(card.content)?.[1] ?? "";
    expect(nonce).not.toBe("");
    r.server.push(dm("222", `approve ${nonce}`));
    await eventually(() => expect(refused(r) === 1).toBe(true));
    r.server.push(dm("111", `approve ${nonce}`, { id: "m-again" }));
    await eventually(() => expect(r.decisions.length === 1).toBe(true));
    expect(r.decisions).toEqual([["a1", "approve"]]);
    r.finish?.();
  });

  it("offers reply words alone when the ids are too long for a button", async () => {
    const r = await startRig();
    await connect(r);
    const card = await offer(r, "create notes.md", "a".repeat(80));
    expect(card.components).toBeUndefined();
    expect(card.content).toMatch(/Reply `approve \S+`/u);
    r.finish?.();
  });
});
