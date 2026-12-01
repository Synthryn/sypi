import { describe, expect, it } from "vitest";
import { connect, dispatch, dm, offer, press, refused, startRig, until } from "./rig.ts";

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
    await until(() => refused(r) === 1, "the refusal");
    expect(r.decisions).toEqual([]);
    press(r, "111", id);
    await until(() => r.decisions.length === 1, "the decision");
    expect(r.decisions).toEqual([["a1", "approve"]]);
    // Discord is told the press arrived.
    await until(() => r.h.calls("POST /interactions/i1/tok/callback").length >= 1, "the ack");
    expect(r.h.calls("POST /interactions/i1/tok/callback")[0]?.body).toEqual({ type: 6 });
    press(r, "111", id);
    await until(() => refused(r) === 2, "the replay refusal");
    expect(r.decisions).toHaveLength(1);
    r.finish?.();
  });

  it("a forged value, a wrong button or a malformed press settles nothing", async () => {
    const r = await startRig();
    await connect(r);
    press(r, "111", "sypi_approve:a1:guess");
    press(r, "111", "other_button:a1:guess");
    press(r, "111", "sypi_approve");
    r.server.push(dispatch("INTERACTION_CREATE", { type: 2, id: "i1", token: "tok" }));
    await until(() => refused(r) === 1, "the refusal");
    expect(r.decisions).toEqual([]);
  });

  it("takes where a press came from from Discord, not from the button", async () => {
    const r = await startRig();
    await connect(r);
    const card = await offer(r, "create notes.md");
    const id = card.components?.[0]?.components[0]?.custom_id ?? "";
    press(r, "111", id, { channel: "400000000000000077" });
    press(r, "111", id, { reference: "m-9" });
    await until(() => refused(r) === 2, "both refusals");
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
    await until(() => refused(r) === 1, "the refusal of a user who is not an approver");
    r.server.push(dm("111", `approve ${nonce}`, { id: "m-again" }));
    await until(() => r.decisions.length === 1, "the decision");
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
