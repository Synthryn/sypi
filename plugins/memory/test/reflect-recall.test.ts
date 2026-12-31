import { expect, it } from "vitest";
import { fakeHost, records, seed, type FakeHost } from "./fake-host.ts";

const SUMMARY = "The user prefers tabs, a 100 column limit and single quotes.";
const stored = (host: FakeHost) => host.call("memory-list", null);
const listed = (host: FakeHost) => records(host).map(({ id }) => id);
const approve = (proposed: { readonly id?: unknown }) => ({
  arguments: { text: String(proposed.id) },
});

it("reflect proposes a summary of the related memories and saves nothing until the user approves", async () => {
  const host = fakeHost({ reflection: SUMMARY });
  await seed(host);
  const before = listed(host);
  const proposed = await host.call("memory-reflect", { arguments: { text: "style" } });
  expect(proposed).toMatchObject({ kind: "proposed", text: SUMMARY, saved: false });
  expect(proposed["sources"]).toHaveLength(3);
  expect(proposed["sources"]).toEqual(
    expect.arrayContaining(["style-quotes", "style-tabs", "style-width"]),
  );
  // The model saw the related notes and not the unrelated one.
  expect(host.children[0]).toContain("[style-tabs]");
  expect(host.children[0]).not.toContain("5432");
  expect(listed(host)).toEqual(before);
  // The proposal is shown to the user with how to decide.
  const shown = host.effects.filter((effect) => effect.kind === "presentation.publish");
  expect(JSON.stringify(shown.at(-1))).toContain(`/memory-reflect-apply ${String(proposed["id"])}`);

  const applied = await host.call("memory-reflect-apply", approve(proposed));
  expect(applied).toMatchObject({ kind: "applied", id: proposed["id"] });
  expect(listed(host)).toContain(proposed["id"]);
  const record = records(host).find(({ id }) => id === proposed["id"]);
  expect(record?.text).toBe(SUMMARY);
  expect(record?.source.label).toContain("style-tabs");
  // The sources stay, and an approved proposal cannot be applied twice.
  expect(listed(host)).toEqual(expect.arrayContaining(before));
  expect(await host.call("memory-reflect-apply", approve(proposed))).toMatchObject({
    kind: "refused",
  });
});

it("a discarded proposal is never saved", async () => {
  const host = fakeHost({ reflection: SUMMARY });
  await seed(host);
  const before = listed(host);
  const proposed = await host.call("memory-reflect", { arguments: { text: "style" } });
  expect(await host.call("memory-reflect-discard", null)).toEqual({
    kind: "discarded",
    existed: true,
  });
  expect(await host.call("memory-reflect-apply", approve(proposed))).toMatchObject({
    kind: "refused",
  });
  expect(listed(host)).toEqual(before);
  expect(await stored(host)).toMatchObject({ kind: "listed" });
});

it("the model's reflect tool asks through a child and still waits for the user", async () => {
  const host = fakeHost({ reflection: SUMMARY });
  await seed(host);
  const proposed = await host.call("memory.reflect", { topic: "style" });
  expect(proposed).toMatchObject({ kind: "proposed", saved: false });
  expect(host.effects.map(({ kind }) => kind)).toEqual(
    expect.arrayContaining(["child.roles", "child.start", "child.await"]),
  );
  expect(listed(host)).not.toContain(proposed["id"]);
  expect(await host.call("memory-reflect-apply", approve(proposed))).toMatchObject({
    kind: "applied",
  });
});

it("approves only the summary the user was shown", async () => {
  const host = fakeHost({ reflection: SUMMARY });
  await seed(host);
  const before = listed(host);
  const first = await host.call("memory-reflect", { arguments: { text: "style" } });
  const second = await host.call("memory-reflect", { arguments: { text: "indentation style" } });
  for (const input of [{ arguments: null }, { arguments: { text: "" } }, approve(first)]) {
    host.effects.length = 0;
    expect(await host.call("memory-reflect-apply", input)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(String(second["id"])) as string,
    });
    // The summary that waits is shown again, with its id under it.
    const shown = JSON.stringify(
      host.effects.filter(({ kind }) => kind === "presentation.publish").at(-1),
    );
    expect(shown).toContain(SUMMARY);
    expect(shown).toContain(`/memory-reflect-apply ${String(second["id"])}`);
  }
  expect(listed(host)).toEqual(before);
  expect(await host.call("memory-reflect-apply", approve(second))).toMatchObject({
    kind: "applied",
  });
});

it("reflect refuses with setup help when no reflection model is bound, and when too little is related", async () => {
  const unbound = fakeHost({ reflection: null });
  await seed(unbound);
  const refused = await unbound.call("memory.reflect", { topic: "style" });
  expect(refused).toMatchObject({ kind: "refused" });
  expect(refused["reason"]).toContain("reflect");
  expect(
    await unbound.call("memory-reflect-apply", { arguments: { text: "summary" } }),
  ).toMatchObject({ kind: "refused" });

  const sparse = fakeHost({ reflection: SUMMARY });
  await sparse.save("only", "A lone memory about deployments");
  expect(await sparse.call("memory-reflect", { arguments: { text: "deployments" } })).toMatchObject(
    { kind: "refused" },
  );
  expect(sparse.children).toEqual([]);
});

it("the role asked and how many memories are read are settings", async () => {
  const host = fakeHost({ reflection: SUMMARY, config: { reflectMaxMemories: 2 } });
  await seed(host);
  const proposed = await host.call("memory-reflect", { arguments: { text: "style" } });
  expect(proposed["sources"]).toHaveLength(2);
  host.config.value = { reflectRole: "other", reflectMaxMemories: 3 };
  const tool = await host.call("memory.reflect", { topic: "style" });
  expect(tool).toMatchObject({ kind: "refused" });
});

it("the list panel carries the pending summary until it is approved or discarded", async () => {
  const host = fakeHost({ reflection: SUMMARY });
  await seed(host);
  const pending = () => {
    const shown = host.effects.filter((effect) => effect.kind === "presentation.publish").at(-1);
    const root = (
      shown as unknown as { delivery: { view: { root: { children: { nodeId: string }[] } } } }
    ).delivery.view.root;
    return root.children.find((child) => child.nodeId === "pending");
  };
  await stored(host);
  expect(pending()).toBeUndefined();
  await host.call("memory-reflect", { arguments: { text: "style" } });
  await stored(host);
  expect(JSON.stringify(pending())).toContain(SUMMARY);
  await host.call("memory-reflect-discard", null);
  await stored(host);
  expect(pending()).toBeUndefined();
  const proposed = await host.call("memory-reflect", { arguments: { text: "style" } });
  await host.call("memory-reflect-apply", approve(proposed));
  await stored(host);
  expect(pending()).toBeUndefined();
});
