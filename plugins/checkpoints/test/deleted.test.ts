import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "../src/context.ts";
import { Store } from "../src/store.ts";

let data: string | undefined;
afterEach(() => data && rmSync(data, { recursive: true, force: true }));

describe("a deleted session", () => {
  it("leaves no prompts or file copies in any workspace folder", () => {
    data = mkdtempSync(join(tmpdir(), "checkpoints-deleted-"));
    const other = new Store(join(data, "one"));
    const blob = other.put(Buffer.from("secret"));
    Object.assign(other.load("gone"), {
      seq: 1,
      turns: [
        {
          id: "r",
          n: 1,
          at: 1,
          prompt: "private words",
          label: "",
          files: [{ path: "a", before: blob, after: blob, at: 1 }],
        },
      ],
    });
    other.save("gone");
    other.save("kept");
    new Store(join(data, "two")).forget("gone");
    const reread = new Store(join(data, "one"));
    expect(reread.load("gone").turns).toEqual([]);
    expect(reread.get(blob)).toBeUndefined();
  });
});

describe("another session's checkpoints", () => {
  it.each([
    ["first", "second"],
    ["second", "first"],
  ])("stay whole when the %s session is deleted and not the %s", (gone, kept) => {
    data = mkdtempSync(join(tmpdir(), "checkpoints-deleted-"));
    const store = new Store(join(data, "one"));
    const shared = store.put(Buffer.from("in both"));
    for (const id of [gone, kept]) {
      const own = store.put(Buffer.from(`only ${id}`));
      Object.assign(store.load(id), {
        turns: [
          {
            id: "r",
            n: 1,
            at: 1,
            label: id,
            files: [{ path: "a", before: shared, after: own }],
          },
        ],
      });
      store.save(id);
    }

    store.forget(gone);
    const reread = new Store(join(data, "one"));
    expect(reread.load(gone).turns).toEqual([]);
    expect(reread.load(kept).turns.map((turn) => turn.label)).toEqual([kept]);
    expect(reread.get(shared)?.toString()).toBe("in both");
    expect(reread.get(reread.load(kept).turns[0]?.files[0]?.after ?? "")?.toString()).toBe(
      `only ${kept}`,
    );
    expect(readdirSync(join(data, "one", "blobs"))).toHaveLength(2);
  });
});

describe("a deleted session's context checkpoint", () => {
  it("is erased without a file index, and is not written back from memory", () => {
    data = mkdtempSync(join(tmpdir(), "checkpoints-deleted-"));
    const directory = join(data, "one");
    const context = new Context(new Store(directory).directory);
    context.collapses("gone", [{ id: "1" }]);
    context.checkpoint("gone", "private goal");
    context.rewind("gone", "private report");
    context.checkpoint("gone", "another private goal");

    new Store(join(data, "two")).forget("gone");
    context.forget("gone");
    expect(context.rewind("gone", "late")).toBe("No checkpoint is open.");
    context.collapses("gone", [{ id: "2" }]);

    expect(existsSync(join(directory, "gone.context.json"))).toBe(false);
    expect(readdirSync(directory)).toEqual(["blobs"]);
  });
});
