import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import { RevertConsumer, type Request } from "../src/consumer.ts";
import { parseRevert, placeOf } from "../src/revert.ts";

const scope = { profileId: "profile" } as PluginHostScope;
const instance = { instanceId: "instance", profileId: "profile" } as unknown as PluginHostInstance;

let root = "";
let writes: {
  path?: string;
  expectedDigest?: string | null;
  oldText?: string;
  newText?: string;
}[] = [];
let outcome: { status: string; reason?: string } = { status: "completed" };

/** Stands in for the host: records the write and, once approved, does what the host does. */
const request = (async (method: string, params: Record<string, unknown>) => {
  if (method === "host.effect.admit") {
    const effect = params["effect"] as (typeof writes)[number];
    writes.push(effect);
    return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
  }
  if (outcome.status === "completed") {
    const { path = "", oldText = "", newText = "" } = writes.at(-1) ?? {};
    writeFileSync(path, readFileSync(path, "utf8").replace(oldText, newText));
  }
  return { ...outcome, value: null };
}) as unknown as Request;

const consumer = () => new RevertConsumer(instance, request, root);
const argument = (value: object) => JSON.stringify(value);
const file = (name: string) => readFileSync(join(root, name), "utf8");

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-revert-")));
  writes = [];
  outcome = { status: "completed" };
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.ts"), "one\nNEW\nthree\nfour\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("revert-hunk", () => {
  it("writes the old text back through one workspace write that carries the file's digest", async () => {
    const done = await consumer().command(
      "o",
      scope,
      argument({ path: "src/a.ts", now: "one\nNEW\nthree", was: "one\nOLD\nthree" }),
      1000,
    );
    expect(file("src/a.ts")).toBe("one\nOLD\nthree\nfour\n");
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ oldText: "one\nNEW\nthree", newText: "one\nOLD\nthree" });
    expect(writes[0]?.expectedDigest).toMatch(/^[0-9a-f]{64}$/u);
    expect(done.status).toContain("src/a.ts");
  });

  it("removes lines a change only added, with one line break, wherever they sit", async () => {
    writeFileSync(join(root, "src/b.ts"), "x\nADDED\ny\n");
    await consumer().command(
      "o",
      scope,
      argument({ path: "src/b.ts", now: "ADDED", was: "" }),
      1000,
    );
    expect(file("src/b.ts")).toBe("x\ny\n");
    writeFileSync(join(root, "src/c.ts"), "x\ny\nADDED");
    await consumer().command(
      "o",
      scope,
      argument({ path: "src/c.ts", now: "ADDED", was: "" }),
      1000,
    );
    expect(file("src/c.ts")).toBe("x\ny");
  });

  it("refuses, naming the file and writing nothing, when the change is no longer there once", async () => {
    writeFileSync(join(root, "src/a.ts"), "one\nEDITED\nthree\n");
    await expect(
      consumer().command(
        "o",
        scope,
        argument({ path: "src/a.ts", now: "one\nNEW\nthree", was: "x" }),
        1000,
      ),
    ).rejects.toThrow(/src\/a\.ts: the file changed since the edit/u);
    writeFileSync(join(root, "src/a.ts"), "NEW\nNEW\n");
    await expect(
      consumer().command("o", scope, argument({ path: "src/a.ts", now: "NEW", was: "x" }), 1000),
    ).rejects.toThrow(/not there once/u);
    expect(writes).toEqual([]);
  });

  it("does not take a match that starts or ends inside a line", () => {
    expect(() => placeOf("f", "xNEW\n", { path: "f", now: "NEW", was: "OLD" })).toThrow(
      /not there once/u,
    );
    expect(() => placeOf("f", "NEWx\n", { path: "f", now: "NEW", was: "OLD" })).toThrow(
      /not there once/u,
    );
    expect(placeOf("f", "a\nNEW\n", { path: "f", now: "NEW", was: "OLD" })).toEqual({
      oldText: "NEW",
      newText: "OLD",
    });
  });

  it("names the file when the host denies the write", async () => {
    outcome = { status: "failed", reason: "not-authorized" };
    await expect(
      consumer().command("o", scope, argument({ path: "src/a.ts", now: "NEW", was: "OLD" }), 1000),
    ).rejects.toThrow(/src\/a\.ts: workspace\.write: failed \(not-authorized\)/u);
    expect(file("src/a.ts")).toContain("NEW");
  });

  it("refuses paths outside the workspace, missing files and links out of it", async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "sypi-revert-out-")));
    writeFileSync(join(outside, "secret"), "NEW\n");
    symlinkSync(join(outside, "secret"), join(root, "src/link"));
    for (const [path, why] of [
      ["../outside", /outside the workspace/u],
      ["src/none.ts", /no longer exists/u],
      ["src/link", /not a regular file/u],
    ] as const)
      await expect(
        consumer().command("o", scope, argument({ path, now: "NEW", was: "OLD" }), 1000),
      ).rejects.toThrow(why);
    rmSync(outside, { recursive: true, force: true });
    expect(writes).toEqual([]);
  });

  it("refuses an argument that is not a change, an empty find text and an oversized side", () => {
    expect(() => parseRevert("not json")).toThrow(/not a change/u);
    expect(() => parseRevert(argument({ path: "a" }))).toThrow(/not a change/u);
    expect(() => parseRevert(argument({ path: "a", now: "", was: "x" }))).toThrow(
      /no text to find/u,
    );
    expect(() => parseRevert(argument({ path: "a", now: "x".repeat(12_001), was: "" }))).toThrow(
      /too large/u,
    );
  });
});
