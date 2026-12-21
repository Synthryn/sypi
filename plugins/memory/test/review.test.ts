import { expect, it } from "vitest";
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
