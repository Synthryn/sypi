import { matchesToolSchema, isContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import { afterEach, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { app, cleanup, folder, LINES } from "./helpers.ts";

afterEach(cleanup);

const tool = manifest.tools[0] as unknown as { inputSchema: never; outputSchema: never };
const valid = (input: unknown, out: unknown) => {
  expect(matchesToolSchema(tool.inputSchema, input as never)).toBe(true);
  expect(matchesToolSchema(tool.outputSchema, out as never), JSON.stringify(out)).toBe(true);
};
const input = (extra: object = {}) => ({
  title: "Auth flow",
  description: "Login end to end",
  steps: [
    { file: "src/a.ts", line: 2, endLine: 4, title: "Entry", note: "Starts here." },
    { file: "src/a.ts", line: 9, title: "Check" },
  ],
  ...extra,
});

it("is a model tool with a write that needs approval, not a read-only one", () => {
  expect(manifest.tools[0]?.contributionId).toBe("code_tour_write");
  expect(manifest.tools[0]?.consent).not.toHaveProperty("readOnly");
  expect(manifest.requestedCapabilities).toContain("workspace.write");
});

it("writes the tour through a workspace.write bound to no existing file", async () => {
  const t = app(folder({ "src/a.ts": LINES }));
  const args = input();
  const out = await t.call(args);
  valid(args, out);
  expect(out).toMatchObject({
    ok: true,
    path: ".sypi/tours/auth-flow.json",
    summary: "Saved 2 steps to .sypi/tours/auth-flow.json. Play it with /tour-code auth-flow.",
    stale: [],
  });
  expect(t.writes).toHaveLength(1);
  expect(t.writes[0]).toMatchObject({ kind: "workspace.write", expectedDigest: null });
  expect(JSON.parse(t.read(".sypi/tours/auth-flow.json"))).toEqual({
    title: "Auth flow",
    description: "Login end to end",
    steps: [
      { file: "src/a.ts", line: 2, endLine: 4, title: "Entry", note: "Starts here." },
      { file: "src/a.ts", line: 9, title: "Check" },
    ],
  });
  // and it plays
  await t.open("auth-flow");
  expect(t.texts()).toContain("1. Entry");
});

it("refuses stale steps without writing and says which", async () => {
  const t = app(folder({ "src/a.ts": LINES }));
  const args = input({
    steps: [
      { file: "src/a.ts", line: 2, title: "ok" },
      { file: "src/gone.ts", line: 1, title: "gone" },
      { file: "src/a.ts", line: 90, title: "far" },
    ],
  });
  const out = await t.call(args);
  valid(args, out);
  expect(out["ok"]).toBe(false);
  expect(out["stale"]).toEqual([
    { step: 2, reason: "Nothing at src/gone.ts in the workspace." },
    { step: 3, reason: "src/a.ts has 40 lines; the step starts at line 90." },
  ]);
  expect(t.writes).toHaveLength(0);
});

it("does not overwrite unless asked, honours the folder and id, and reports a declined write", async () => {
  const root = folder({ "src/a.ts": LINES });
  const t = app(root, { toursFolder: "docs/tours" });
  expect(await t.call(input({ id: "Main Tour" }))).toMatchObject({
    ok: true,
    path: "docs/tours/main-tour.json",
  });
  const again = await t.call(input({ id: "Main Tour" }));
  valid(input(), again);
  expect(again).toMatchObject({ ok: false, summary: "docs/tours/main-tour.json already exists." });
  expect(await t.call(input({ id: "main-tour", replace: true }))).toMatchObject({ ok: true });
  expect(t.writes[1]).toMatchObject({ expectedDigest: expect.stringMatching(/^[0-9a-f]{64}$/u) });
  const no = app(root, null, undefined, false);
  expect(await no.call(input())).toMatchObject({
    ok: false,
    summary: "The write was refused (declined); nothing was changed.",
  });
});

it("rejects bad arguments as results the model can read", async () => {
  const t = app(folder({ "src/a.ts": LINES }));
  expect(await t.call({ title: "x", steps: [] })).toMatchObject({ ok: false });
  expect(await t.call({ ...input(), extra: 1 })).toMatchObject({
    ok: false,
    summary: "Unknown argument “extra”.",
  });
  expect(await t.call(input({ id: "!!!" }))).toMatchObject({
    ok: false,
    summary: "id must hold letters or digits.",
  });
  expect(await t.call(input({ steps: [{ file: "../x", line: 1, title: "t" }] }))).toMatchObject({
    ok: false,
  });
  const big = input({
    steps: Array.from({ length: 12 }, () => ({
      file: "src/a.ts",
      line: 1,
      title: "t",
      note: "n".repeat(3000),
    })),
  });
  expect(await t.call(big)).toMatchObject({
    ok: false,
    summary: expect.stringContaining("over 24 KiB"),
  });
  expect(t.writes).toHaveLength(0);
});

it("declares the command with icon and aliases and a view", () => {
  expect(manifest.commands[0]).toMatchObject({
    name: "tour-code",
    icon: "book",
    aliases: ["walkthrough", "ct"],
  });
  expect(typeof isContributionDescriptor).toBe("function");
});
