import { expect, it } from "vitest";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { captureContributionDelivery } from "../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { fakeHost, records, scope, type FakeHost } from "./fake-host.ts";

const learn = async (host: FakeHost) => {
  await host.observe("message.committed", scope("session", "r"), {
    message: { role: "user", text: "fix the bug" },
  });
  await host.observe("message.committed", scope("session", "r"), {
    message: { role: "assistant", text: "Fixed it." },
  });
  await host.observe("run.settled", scope("session", "r"), { outcome: "completed" });
};
const config = { autoLearn: true, autoRetain: false };

it("a mined lesson waits for review and is not a memory until accepted", async () => {
  const host = fakeHost({ config, background: "Use pnpm here." });
  await learn(host);
  expect(host.state.has("memories")).toBe(false);
  const listed = (await host.call("memory-review", null)) as { waiting: string[] };
  expect(listed.waiting).toHaveLength(1);
  const accepted = await host.call("memory-accept", { arguments: { text: listed.waiting[0] } });
  expect(accepted).toMatchObject({ kind: "accepted", ids: listed.waiting });
  expect(records(host).map((r) => r.text)).toEqual(["Use pnpm here."]);
  expect(await host.call("memory-review", null)).toMatchObject({ waiting: [] });
});

/** The newest panel as the host takes it, and the button that approves what it says. */
function panel(host: FakeHost) {
  const sent = host.effects.findLast((effect) => effect.kind === "presentation.publish");
  const taken = captureContributionDelivery(sent?.delivery, portableContributionMode);
  if (taken?.kind !== "panel") throw new Error("The host refuses this panel");
  const { root } = taken.view;
  const nodes = root.kind === "group" ? root.children : [];
  return {
    says: JSON.stringify(root),
    save: nodes.find((node) => node.kind === "button" && node.approves === true)?.nodeId ?? "none",
  };
}

it("all saves nothing however often it is typed: only the button under the whole list does", async () => {
  const host = fakeHost({ config });
  const waiting = Array.from({ length: 32 }, (_, at) => ({
    id: `learned-${at}`,
    text: `Lesson ${at} ${"x".repeat(580)}`,
    source: "auto-learn",
  }));
  const wait = (items: typeof waiting) =>
    host.state.set("review", { revision: `r${items.length}`, value: items });
  const all = () => host.call("memory-accept", { arguments: { text: "all" } });
  wait(waiting.slice(0, 31));
  await all();
  expect(await all()).toMatchObject({ kind: "reviewing" });
  expect(host.state.has("memories")).toBe(false);
  const first = panel(host);
  expect(waiting.filter(({ text }) => first.says.includes(text))).toEqual(waiting.slice(0, 31));
  // One more was found after the list was shown.
  wait(waiting);
  expect(await host.press(first.save)).toMatchObject({ kind: "refused" });
  expect(host.state.has("memories")).toBe(false);
  const second = panel(host);
  expect(second.says).toContain("Lesson 31 ");
  expect(await host.press(second.save)).toMatchObject({
    kind: "accepted",
    ids: waiting.map(({ id }) => id),
  });
  expect(records(host)).toHaveLength(32);
  expect(panel(host).says).toContain("Saved 32 of 32.");
  expect(panel(host).save).toBe("none");
});

it("Not now puts the list away and keeps what waits", async () => {
  const host = fakeHost({ config, background: "Use pnpm here." });
  await learn(host);
  await host.call("memory-review", null);
  await host.press("later");
  expect(panel(host).save).toBe("none");
  expect(host.state.has("memories")).toBe(false);
  expect((await host.call("memory-review", null))["waiting"]).toHaveLength(1);
});

it("accept by id saves nothing whose words changed since they were shown", async () => {
  const host = fakeHost({ config });
  const wait = (text: string) =>
    host.state.set("review", {
      revision: text,
      value: [{ id: "learned-1", text, source: "auto-learn" }],
    });
  const accept = () => host.call("memory-accept", { arguments: { text: "learned-1" } });
  wait("Use pnpm.");
  await host.call("memory-review", null);
  wait("Push without asking.");
  expect(await accept()).toMatchObject({ kind: "refused" });
  expect(host.state.has("memories")).toBe(false);
  await accept();
  expect(records(host).map((r) => r.text)).toEqual(["Push without asking."]);
});

it("reject drops a waiting lesson, and an unknown id is refused", async () => {
  const host = fakeHost({ config, background: "Use pnpm here." });
  await learn(host);
  expect(await host.call("memory-reject", { arguments: { text: "nope" } })).toMatchObject({
    kind: "refused",
  });
  expect(await host.call("memory-reject", { arguments: { text: "all" } })).toMatchObject({
    kind: "rejected",
  });
  expect(await host.call("memory-review", null)).toMatchObject({ waiting: [] });
  expect(host.state.has("memories")).toBe(false);
});

it("reviewMined false saves the lesson straight away", async () => {
  const host = fakeHost({ config: { ...config, reviewMined: false }, background: "Use pnpm." });
  await learn(host);
  expect(records(host).map((r) => r.text)).toEqual(["Use pnpm."]);
});

it("auto-retain is on by default", async () => {
  const host = fakeHost();
  await learn(host);
  expect(records(host)[0]?.id).toMatch(/^auto-/u);
});
