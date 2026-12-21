import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostInstance } from "@synthryn/sypi/sdk/host";
import { afterEach, expect, it } from "vitest";
import { declarationsFor } from "../src/declarations.ts";
import { Host, type Request } from "../src/host.ts";
import { numberOf, runMetric } from "../src/metric.ts";
import { Ratchet } from "../src/ratchet.ts";

const boxes: string[] = [];
afterEach(() => boxes.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const instance = { instanceId: "i", profileId: "p" } as unknown as PluginHostInstance;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A workspace whose metric is `node metric.mjs`: it prints the number in score.txt (or what `out` says). */
function app(settings: Record<string, unknown> = {}, files: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-ratchet-")));
  boxes.push(root);
  const all = {
    "metric.mjs":
      'import {readFileSync} from "node:fs"; console.log("building"); console.log(readFileSync("score.txt","utf8").trim());',
    "score.txt": "10",
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const writes: string[] = [];
  let last: Record<string, unknown> = {};
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return {
        configuration: {
          ratchetEnabled: true,
          ratchetCommand: "node metric.mjs",
          ...settings,
        },
      };
    if (method === "host.effect.admit") {
      last = params["effect"] as Record<string, unknown>;
      return { actionId: "a", actionRevision: "r", remainingMs: params["remainingMs"] };
    }
    // The host's write: refuses when the file is not what the effect expected.
    const path = last["path"] as string;
    const current = existsSync(path) ? readFileSync(path, "utf8") : null;
    if ((current === null ? null : sha(current)) !== last["expectedDigest"])
      return { status: "failed", effects: "none", reason: "file-changed" };
    writes.push(path.slice(root.length + 1));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, last["newText"] as string);
    return { status: "completed", value: { status: "written" } };
  }) as Request;
  const ratchet = new Ratchet(new Host(instance, request), runMetric, root);
  const call = async (input: unknown) =>
    (await ratchet.invoke("occ", "s", input as never, new AbortController().signal)) as {
      ok: boolean;
      summary: string;
    };
  return {
    call,
    writes,
    write: (path: string, text: string) => writeFileSync(join(root, path), text),
    remove: (path: string) => rmSync(join(root, path)),
    read: (path: string) => readFileSync(join(root, path), "utf8"),
    exists: (path: string) => existsSync(join(root, path)),
  };
}

it("keeps an improvement as the new baseline and restores only the changed files on a regression", async () => {
  const t = app({}, { "a.ts": "a0", "b.ts": "b0", "c.ts": "c0" });
  expect(await t.call({ action: "start" })).toMatchObject({ ok: true });
  t.write("a.ts", "a1");
  t.write("score.txt", "8");
  expect((await t.call({ action: "measure" })).summary).toMatch(/Kept: 8 beats 10/);
  t.write("a.ts", "a2");
  t.write("b.ts", "b1");
  t.write("score.txt", "9");
  const reverted = await t.call({ action: "measure" });
  expect(reverted.summary).toMatch(/Reverted: 9 is not better than 8/);
  expect([t.read("a.ts"), t.read("b.ts"), t.read("score.txt")]).toEqual(["a1", "b0", "8"]);
  expect(t.read("c.ts")).toBe("c0");
  expect(t.writes.toSorted()).toEqual(["a.ts", "b.ts", "score.txt"]);
});

it("restores a deleted file and reports a new one it cannot delete", async () => {
  const t = app({}, { "a.ts": "a0" });
  await t.call({ action: "start" });
  t.remove("a.ts");
  t.write("new.ts", "n");
  t.write("score.txt", "50");
  const result = await t.call({ action: "measure" });
  expect(result.summary).toMatch(/New files stay.*new\.ts/);
  expect(t.exists("new.ts")).toBe(true);
  expect(t.read("score.txt")).toBe("10");
  expect(t.read("a.ts")).toBe("a0");
});

it("does not restore a file the metric command itself rewrote", async () => {
  const t = app(
    { ratchetCommand: "node metric.mjs" },
    {
      "metric.mjs":
        'import {readFileSync,writeFileSync} from "node:fs"; writeFileSync("cache.txt", String(Math.random())); console.log(readFileSync("score.txt","utf8"));',
      "cache.txt": "old",
    },
  );
  await t.call({ action: "start" });
  const cache = t.read("cache.txt");
  t.write("score.txt", "99");
  await t.call({ action: "measure" });
  expect(t.read("cache.txt")).not.toBe(cache); // the metric's own new output stays
  expect(t.read("score.txt")).toBe("10");
  expect(t.writes).toEqual(["score.txt"]);
});

it("treats higher as better when set, and stops at the target", async () => {
  const t = app({ ratchetDirection: "higher" });
  await t.call({ action: "start", target: 20 });
  t.write("score.txt", "12");
  expect((await t.call({ action: "measure" })).summary).toMatch(/Kept: 12/);
  t.write("score.txt", "25");
  expect((await t.call({ action: "measure" })).summary).toMatch(/Ended: the target was reached/);
  t.write("score.txt", "30");
  expect(await t.call({ action: "measure" })).toMatchObject({ ok: false });
});

it("stops when the budget is used up, whichever of the agent's and the setting's is smaller", async () => {
  const t = app({ ratchetMaxIterations: 5 });
  await t.call({ action: "start", budget: 2 });
  t.write("score.txt", "9");
  await t.call({ action: "measure" });
  t.write("score.txt", "8");
  expect((await t.call({ action: "measure" })).summary).toMatch(/Ended: the budget is used up/);
  const capped = app({ ratchetMaxIterations: 1 });
  await capped.call({ action: "start", budget: 50 });
  capped.write("score.txt", "9");
  expect((await capped.call({ action: "measure" })).summary).toMatch(/budget is used up/);
});

it("reports output without a number and changes nothing", async () => {
  const t = app({}, { "metric.mjs": 'console.log("all green, no figure");' });
  expect(await t.call({ action: "start" })).toMatchObject({
    ok: false,
    summary: expect.stringMatching(/No number in the metric output/),
  });
  expect(await t.call({ action: "status" })).toMatchObject({ ok: false });
});

it("is off by default and the model cannot name the command", async () => {
  expect(declarationsFor(false).map((d) => d.contributionId)).not.toContain("ratchet");
  expect(declarationsFor(true).map((d) => d.contributionId)).toContain("ratchet");
  const off = app({ ratchetEnabled: false });
  expect(await off.call({ action: "start" })).toMatchObject({
    ok: false,
    summary: expect.stringMatching(/turned off/),
  });
  const t = app({ ratchetCommand: "" });
  expect((await t.call({ action: "start", command: "echo 1" })).summary).toMatch(
    /Unknown argument/,
  );
  expect((await t.call({ action: "start" })).summary).toMatch(/No metric command is set/);
});

it("refuses to measure when nothing changed", async () => {
  const t = app();
  await t.call({ action: "start" });
  expect((await t.call({ action: "measure" })).summary).toMatch(/No file changed/);
});

it("reads METRIC lines over trailing numbers, else the last number of the last line", () => {
  expect(numberOf("METRIC 3.5\nwarnings: 12\n")).toBe(3.5);
  expect(numberOf("ran 4 tests in 1.5s\n\n")).toBe(1.5);
  expect(numberOf("nothing here")).toBeUndefined();
});
