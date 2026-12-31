import { expect, it } from "vitest";
import {
  answer,
  command,
  flush,
  harness,
  inbound,
  instance,
  offered,
  waiting,
} from "./channels.fixture.ts";

it("offers an approval only for a run a channel message started, to a sender enabled for approvals", async () => {
  const h = harness();
  expect(h.hub.offerApproval({ submissionId: "unrelated", approvalId: "a0", summary: "x" })).toBe(
    false,
  );
  h.hub.handle(instance, inbound("U2")); // U2 may talk but may not answer approvals.
  await flush();
  expect(h.hub.offerApproval({ submissionId: "s1", approvalId: "a1", summary: "x" })).toBe(false);
  expect(h.records.at(-1)).toMatchObject({ event: "approval-refused", sender: "U2" });
  expect(h.notices.some((n) => n.method === "plugin.channel.approval")).toBe(false);
});

it("accepts an exact answer once, records it, and refuses a replay", async () => {
  const h = harness();
  const offer = await waiting(h);
  expect(offer.summary).toBe("Write a.txt");
  expect(offer.expiresAt).toBe(1_000_000 + 5 * 60_000);
  h.hub.handle(instance, answer({ nonce: offer.nonce }));
  await flush();
  expect(h.decisions).toEqual([["a1", "approve"]]);
  expect(h.records.at(-1)).toMatchObject({
    event: "approval-answered",
    detail: "approved once",
    sender: "U1",
  });
  h.hub.handle(instance, answer({ nonce: offer.nonce }));
  await flush();
  expect(h.decisions).toHaveLength(1);
  expect(h.records.at(-1)).toMatchObject({
    event: "approval-refused",
    detail: "no such waiting approval",
  });
});

it("denies with the same code and says when the approval was already settled", async () => {
  const h = harness();
  const offer = await waiting(h);
  h.setSettle(false);
  h.hub.handle(instance, answer({ nonce: offer.nonce, decision: "deny" }));
  await flush();
  expect(h.decisions).toEqual([["a1", "deny"]]);
  expect(h.records.at(-1)).toMatchObject({ event: "approval-answered", detail: "already settled" });
  expect(h.notices.at(-1)).toMatchObject({
    method: "plugin.channel.reply",
    params: { text: "That approval was already settled." },
  });
});

it("reports a failed decision as a failure, not as already settled", async () => {
  const h = harness();
  const offer = await waiting(h);
  h.setSettle(new Error("profile unavailable: token=sk-live-abc123"));
  h.hub.handle(instance, answer({ nonce: offer.nonce }));
  await flush();
  expect(h.records.at(-1)).toMatchObject({
    event: "approval-answered",
    detail: "decision failed",
  });
  expect(JSON.stringify(h.records)).not.toContain("sk-live-abc123");
  expect(h.notices.at(-1)).toMatchObject({
    method: "plugin.channel.reply",
    params: { text: "That answer could not be applied. Answer the approval on screen." },
  });
});

it("refuses an expired code, and the offer is gone afterwards", async () => {
  const h = harness();
  const offer = await waiting(h);
  h.tick(5 * 60_000);
  h.hub.handle(instance, answer({ nonce: offer.nonce }));
  await flush();
  expect(h.decisions).toEqual([]);
  expect(h.records.at(-1)).toMatchObject({ event: "approval-refused", detail: "the code expired" });
  h.hub.handle(instance, answer({ nonce: offer.nonce }));
  await flush();
  expect(h.records.at(-1)?.detail).toBe("no such waiting approval");
});

it("voids the offer after three wrong codes, even when the right one follows", async () => {
  const h = harness();
  const offer = await waiting(h);
  for (let i = 0; i < 3; i++) h.hub.handle(instance, answer({ nonce: `wrong${i}` }));
  h.hub.handle(instance, answer({ nonce: offer.nonce }));
  await flush();
  expect(h.decisions).toEqual([]);
  expect(
    h.records.filter((entry) => entry.event === "approval-refused").map((entry) => entry.detail),
  ).toEqual(["wrong code", "wrong code", "wrong code", "no such waiting approval"]);
});

it("refuses the right code from a sender not enabled for approvals or another conversation", async () => {
  const h = harness();
  const offer = await waiting(h);
  h.hub.handle(instance, answer({ nonce: offer.nonce, sender: "U2" }));
  h.hub.handle(instance, answer({ nonce: offer.nonce, sender: "U9" }));
  h.hub.handle(instance, answer({ nonce: offer.nonce, conversation: "D2" }));
  h.hub.handle(instance, answer({ nonce: offer.nonce, channelId: "mail" }));
  await flush();
  expect(h.decisions).toEqual([]);
  expect(h.records.filter((entry) => entry.event === "approval-refused")).toHaveLength(3);
  expect(h.records.filter((entry) => entry.event === "dropped")).toHaveLength(1);
  // Only the allowed sender U2 is told; the stranger U9 hears nothing.
  const replies = h.notices.filter((n) => n.method === "plugin.channel.reply");
  expect(replies).toHaveLength(2);
  h.hub.handle(instance, answer({ nonce: offer.nonce }));
  await flush();
  expect(h.decisions).toEqual([["a1", "approve"]]);
});

it("revoking the approver setting takes effect on an offer already made", async () => {
  const settings = { chatSenders: "U1", chatApprovers: "U1" };
  const h = harness(settings);
  const offer = await waiting(h);
  settings.chatApprovers = "";
  h.hub.handle(instance, answer({ nonce: offer.nonce }));
  await flush();
  expect(h.decisions).toEqual([]);
  expect(h.records.at(-1)).toMatchObject({ detail: "sender may not answer approvals" });
});

it("an approval settled elsewhere or a package that ended voids its code", async () => {
  const h = harness();
  const offer = await waiting(h);
  h.hub.approvalSettled("a1");
  h.hub.handle(instance, answer({ nonce: offer.nonce }));
  await flush();
  expect(h.decisions).toEqual([]);
  h.hub.handle(instance, inbound("U1", "again"));
  await flush();
  h.setSubmission("s2");
  expect(h.hub.offerApproval({ submissionId: "s1", approvalId: "a2", summary: "x" })).toBe(true);
  h.hub.closeInstance("i1");
  h.hub.handle(instance, answer({ approvalId: "a2", nonce: offered(h).nonce }));
  await flush();
  expect(h.decisions).toEqual([]);
});

it("sends the person to SyPi for an approval whose summary is long or partial, and offers a short one whole", async () => {
  const h = harness();
  h.hub.handle(instance, inbound("U1"));
  await flush();
  expect(
    h.hub.offerApproval({
      submissionId: "s1",
      approvalId: "a1",
      summary: command("x".repeat(1500)),
    }),
  ).toBe(false);
  expect(
    h.hub.offerApproval({
      submissionId: "s1",
      approvalId: "a2",
      summary: "edit a.txt",
      partial: true,
    }),
  ).toBe(false);
  expect(h.notices.some((n) => n.method === "plugin.channel.approval")).toBe(false);
  expect(
    h.notices.flatMap((n) => (n.method === "plugin.channel.reply" ? [n.params.text] : [])),
  ).toEqual([
    "Approval needed: it is too long to show here\nAnswer it in SyPi.",
    "Approval needed: edit a.txt\nAnswer it in SyPi.",
  ]);
  expect(
    h.hub.offerApproval({ submissionId: "s1", approvalId: "a3", summary: command("ls -la") }),
  ).toBe(true);
  expect(offered(h).summary).toBe("Run ls -la");
});

it("tells a sender who may not answer approvals nothing about one", async () => {
  const h = harness();
  h.hub.handle(instance, inbound("U2"));
  await flush();
  const offer = { submissionId: "s1", approvalId: "a1", summary: "edit a.txt", partial: true };
  expect(h.hub.offerApproval(offer)).toBe(false);
  expect(h.notices.some((n) => n.method === "plugin.channel.reply")).toBe(false);
});

it("an approver removed from the senders cannot answer; every refusal is recorded, the tray list is capped", async () => {
  const settings = { chatSenders: "U1", chatApprovers: "U1" };
  const h = harness(settings);
  const offer = await waiting(h);
  settings.chatSenders = "U2";
  h.hub.handle(instance, answer({ nonce: offer.nonce }));
  await flush();
  expect(h.decisions).toEqual([]);
  for (let i = 0; i < 20; i++) h.hub.handle(instance, answer({ approvalId: `nope${i}` }));
  await flush();
  expect(h.records.filter((entry) => entry.event === "approval-refused")).toHaveLength(21);
  expect(h.tray.filter((entry) => entry.event === "approval-refused")).toHaveLength(6);
  expect(h.hub.history().filter((entry) => entry.event === "approval-refused")).toHaveLength(6);
  h.tick(61_000);
  h.hub.handle(instance, answer({ approvalId: "again" }));
  await flush();
  expect(h.tray.filter((entry) => entry.event === "approval-refused")).toHaveLength(7);
});

it("keeps a summary whose UTF-8 bytes exceed the frame guard screen-only", async () => {
  const h = harness();
  h.hub.handle(instance, inbound("U1"));
  await flush();
  // 800 CJK characters: under the character cap, 2400 bytes over the 2048-byte frame guard.
  const summary = command("世".repeat(800));
  expect(h.hub.offerApproval({ submissionId: "s1", approvalId: "a1", summary })).toBe(false);
  expect(h.notices.some((n) => n.method === "plugin.channel.approval")).toBe(false);
  expect(
    h.hub.offerApproval({ submissionId: "s1", approvalId: "a2", summary: "世".repeat(600) }),
  ).toBe(true);
});
