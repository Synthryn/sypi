import { afterEach, expect, it } from "vitest";
import { app, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

it("the model writes a pad, appends to it, reads it by a part of its name and lists the pads", async () => {
  const t = app(folder());
  expect(await t.call("pad.write", { name: "plan", text: "- [ ] first" })).toMatchObject({
    status: "done",
    summary: "Created “plan”.",
  });
  expect(await t.call("pad.write", { name: "Plan", text: "- [ ] second" })).toMatchObject({
    summary: "Added to “plan”.",
  });
  expect(await t.call("pad.read", { name: "pla" })).toMatchObject({
    name: "plan",
    text: "- [ ] first\n- [ ] second",
    bytes: 24,
  });
  await t.call("pad.write", { name: "ideas", text: "x" });
  expect(await t.call("pad.read", {})).toMatchObject({
    summary: "2 pads",
    pads: ["ideas (1 bytes)", "plan (24 bytes)"],
  });
});

it("replace overwrites the whole pad", async () => {
  const t = app(folder());
  await t.call("pad.write", { name: "a", text: "old" });
  await t.call("pad.write", { name: "a", text: "new", mode: "replace" });
  expect(await t.call("pad.read", { name: "a" })).toMatchObject({ text: "new" });
});

it("a missing pad is a failed result that lists the pads, not an error", async () => {
  const t = app(folder());
  await t.call("pad.write", { name: "a", text: "x" });
  const got = await t.call("pad.read", { name: "zzz" });
  expect(got).toMatchObject({ status: "failed" });
  expect(got["summary"]).toContain("Pads: a (1 bytes)");
});

it("agentWrite and agentRead turn the model's access off, and back on when changed", async () => {
  const t = app(folder(), { agentWrite: false, agentRead: false });
  expect(await t.call("pad.write", { name: "a", text: "x" })).toMatchObject({ status: "failed" });
  expect(t.store.all()).toEqual([]);
  expect(await t.call("pad.read", {})).toMatchObject({ status: "failed" });
  t.nextConfig({});
  expect(await t.call("pad.write", { name: "a", text: "x" })).toMatchObject({ status: "done" });
  expect(await t.call("pad.read", {})).toMatchObject({ status: "done" });
});

it("maxPadBytes and maxPads refuse what would not fit, and follow the setting", async () => {
  const t = app(folder(), { maxPadBytes: 500, maxPads: 1 });
  expect(await t.call("pad.write", { name: "a", text: "x".repeat(501) })).toMatchObject({
    status: "failed",
    summary: "A pad holds at most 500 bytes.",
  });
  await t.call("pad.write", { name: "a", text: "x" });
  expect(await t.call("pad.write", { name: "b", text: "x" })).toMatchObject({ status: "failed" });
  t.nextConfig({ maxPadBytes: 600, maxPads: 2 });
  expect(await t.call("pad.write", { name: "b", text: "x".repeat(600) })).toMatchObject({
    status: "done",
  });
});

it("refuses a bad mode, a bad name and an unknown setting", async () => {
  const t = app(folder());
  expect(await t.call("pad.write", { name: "a", text: "x", mode: "prepend" })).toMatchObject({
    status: "failed",
  });
  expect(await t.call("pad.write", { name: "../a", text: "x" })).toMatchObject({
    status: "failed",
  });
  t.nextConfig({ colour: "red" });
  await expect(t.call("pad.read", {})).rejects.toThrow("unknown colour");
});
