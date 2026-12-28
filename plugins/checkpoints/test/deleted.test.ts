import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
