import { execFile } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readJsonState,
  resetStateCache,
  updateJsonState,
  writeJsonState,
} from "../src/core/state.ts";

const execFileAsync = promisify(execFile);

const V_SCHEMA = Type.Object({ v: Type.Number() });
const RECORD_SCHEMA = Type.Record(Type.String(), Type.Number());

let home: string;
let previousStateHome: string | undefined;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sypi-state-"));
  previousStateHome = process.env["SYPI_CODING_AGENT_DIR"];
  process.env["SYPI_CODING_AGENT_DIR"] = home;
  resetStateCache();
});
afterEach(() => {
  resetStateCache();
  if (previousStateHome === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env["SYPI_CODING_AGENT_DIR"] = previousStateHome;
  rmSync(home, { recursive: true, force: true });
});

describe("core/state readJsonState", () => {
  it("round-trips a valid file", () => {
    const path = join(home, "s.json");
    writeFileSync(path, JSON.stringify({ v: 1 }));
    expect(readJsonState(path, V_SCHEMA, { v: 0 })).toEqual({ v: 1 });
  });

  it("returns the default silently for a genuinely absent file", () => {
    const notes: string[] = [];
    const value = readJsonState(
      join(home, "nope.json"),
      V_SCHEMA,
      { v: 5 },
      {
        onCorrupt: (m) => notes.push(m),
      },
    );
    expect(value).toEqual({ v: 5 });
    expect(notes).toHaveLength(0); // absence is a first run, not corruption
  });

  it("reuses last-known-good on a transient corrupt read and notifies exactly once", () => {
    const path = join(home, "s.json");
    writeFileSync(path, JSON.stringify({ v: 1 }));
    expect(readJsonState(path, V_SCHEMA, { v: 0 })).toEqual({ v: 1 }); // caches last-good

    writeFileSync(path, '{ "v": '); // a partial write caught mid-truncate
    const notes: string[] = [];
    const opts = { onCorrupt: (m: string): number => notes.push(m) };
    expect(readJsonState(path, V_SCHEMA, { v: 0 }, opts)).toEqual({ v: 1 });
    expect(readJsonState(path, V_SCHEMA, { v: 0 }, opts)).toEqual({ v: 1 });
    expect(notes).toHaveLength(1); // one notice per corruption episode, not per read
    expect(notes[0]).toContain("last known good");
  });

  it("isolates last-known-good from caller mutations", () => {
    const path = join(home, "mutable.json");
    const written = { v: 1 };
    writeJsonState(path, written);
    written.v = 2;
    writeFileSync(path, "broken");
    expect(readJsonState(path, V_SCHEMA, { v: 0 })).toEqual({ v: 1 });

    writeFileSync(path, JSON.stringify({ v: 3 }));
    const read = readJsonState(path, V_SCHEMA, { v: 0 });
    if (read === undefined) throw new Error("expected valid mutable state");
    read.v = 4;
    writeFileSync(path, "broken again");
    expect(readJsonState(path, V_SCHEMA, { v: 0 })).toEqual({ v: 3 });
  });

  it("re-notifies once the file heals and corrupts again (new episode)", () => {
    const path = join(home, "s.json");
    writeFileSync(path, JSON.stringify({ v: 1 }));
    readJsonState(path, V_SCHEMA, { v: 0 });
    const notes: string[] = [];
    const opts = { onCorrupt: (m: string): number => notes.push(m) };

    writeFileSync(path, "broken");
    readJsonState(path, V_SCHEMA, { v: 0 }, opts);
    writeFileSync(path, JSON.stringify({ v: 2 })); // heals
    expect(readJsonState(path, V_SCHEMA, { v: 0 }, opts)).toEqual({ v: 2 });
    writeFileSync(path, "broken again"); // corrupts anew
    readJsonState(path, V_SCHEMA, { v: 0 }, opts);

    expect(notes).toHaveLength(2);
  });

  it("resets to default and notifies when a corrupt file was never read cleanly", () => {
    const path = join(home, "s.json");
    writeFileSync(path, "not json at all");
    const notes: string[] = [];
    const value = readJsonState(path, V_SCHEMA, { v: 9 }, { onCorrupt: (m) => notes.push(m) });
    expect(value).toEqual({ v: 9 });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("reset to default");
  });

  it("treats a schema-invalid file as corrupt", () => {
    const path = join(home, "s.json");
    writeFileSync(path, JSON.stringify({ v: "not a number" }));
    const notes: string[] = [];
    const value = readJsonState(path, V_SCHEMA, { v: 0 }, { onCorrupt: (m) => notes.push(m) });
    expect(value).toEqual({ v: 0 });
    expect(notes).toHaveLength(1);
  });

  it("returns undefined for an absent or corrupt cache (undefined default, silent)", () => {
    expect(readJsonState(join(home, "miss.json"), V_SCHEMA, undefined)).toBeUndefined();
    const path = join(home, "cache.json");
    writeFileSync(path, "corrupt");
    expect(readJsonState(path, V_SCHEMA, undefined)).toBeUndefined();
  });
});

describe("core/state writeJsonState / updateJsonState", () => {
  it("writes atomically and leaves no temp or lock residue", () => {
    const path = join(home, "s.json");
    writeJsonState(path, { v: 42 });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ v: 42 });
    const leftovers = readdirSync(home).filter((f) => f.endsWith(".tmp") || f.endsWith(".lock"));
    expect(leftovers).toEqual([]);
  });

  it("creates a missing same-owner state root", () => {
    const state = join(home, "missing-state");
    process.env["SYPI_CODING_AGENT_DIR"] = state;
    const path = join(state, "s.json");

    writeJsonState(path, { v: 1 });

    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ v: 1 });
  });

  it("refuses a linked state root without touching its target", () => {
    const external = join(home, "external");
    const linkedRoot = join(home, "linked-state");
    mkdirSync(external);
    symlinkSync(external, linkedRoot);
    process.env["SYPI_CODING_AGENT_DIR"] = linkedRoot;

    expect(() => writeJsonState(join(linkedRoot, "s.json"), { v: 1 })).toThrow(
      "state parent is not a same-owner directory",
    );

    expect(readdirSync(external)).toEqual([]);
  });

  it("read-modify-write preserves sibling keys (no lost update)", () => {
    const path = join(home, "map.json");
    updateJsonState(path, RECORD_SCHEMA, {}, (cur) => ({ ...cur, a: 1 }));
    updateJsonState(path, RECORD_SCHEMA, {}, (cur) => ({ ...cur, b: 2 }));
    expect(readJsonState(path, RECORD_SCHEMA, {})).toEqual({ a: 1, b: 2 });
  });

  it("refuses a linked staging path without touching its external target", () => {
    const path = join(home, "linked.json");
    const timestamp = 1_000;
    const temporary = `${path}.${process.pid}.${timestamp}.tmp`;
    const outside = join(home, "outside.json");
    const sentinel = "outside stays unchanged";
    writeFileSync(outside, sentinel);
    symlinkSync(outside, temporary);

    const clock = vi.spyOn(Date, "now").mockReturnValue(timestamp);
    try {
      expect(() => writeJsonState(path, { v: 1 })).toThrow("EEXIST");
    } finally {
      clock.mockRestore();
    }

    expect(readFileSync(outside, "utf8")).toBe(sentinel);
    expect(lstatSync(temporary).isSymbolicLink()).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  it("leaves a crash-left staging file alone and retries through a fresh leaf", () => {
    const path = join(home, "crashed.json");
    const staleTimestamp = 1_000;
    const stale = `${path}.${process.pid}.${staleTimestamp}.tmp`;
    writeFileSync(stale, "crash residue");
    const clock = vi.spyOn(Date, "now").mockReturnValue(staleTimestamp + 1);
    try {
      writeJsonState(path, { v: 1 });
      writeJsonState(path, { v: 2 });
    } finally {
      clock.mockRestore();
    }

    expect(readFileSync(stale, "utf8")).toBe("crash residue");
    expect(readJsonState(path, V_SCHEMA, { v: 0 })).toEqual({ v: 2 });
  });

  it("never steals an old live lock or writes without one", () => {
    const path = join(home, "locked.json");
    const lock = `${path}.lock`;
    mkdirSync(lock);
    const now = Date.now();
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValueOnce(now)
      .mockReturnValue(now + 2_001);
    try {
      expect(() => writeJsonState(path, { v: 1 })).toThrow("state lock remained held");
    } finally {
      clock.mockRestore();
    }
    expect(existsSync(path)).toBe(false);
    expect(existsSync(lock)).toBe(true);
  });

  it("does not remove a replacement lock during owner cleanup", () => {
    const path = join(home, "replaced-lock.json");
    const lock = `${path}.lock`;
    const stamp = join(lock, "owner");

    // External recovery removes this writer's lock and a second writer takes
    // its own. Inode numbers and timestamps cannot tell the replacement apart
    // (ext4 recycles both), so cleanup must go by the stamp inside the lock.
    updateJsonState(path, V_SCHEMA, { v: 0 }, () => {
      rmSync(lock, { recursive: true });
      mkdirSync(lock);
      writeFileSync(stamp, "another-writer");
      return { v: 1 };
    });

    expect(existsSync(lock)).toBe(true);
    expect(readFileSync(stamp, "utf8")).toBe("another-writer");
  });

  it("removes its own lock and stamp when the write completes", () => {
    const path = join(home, "released-lock.json");

    writeJsonState(path, { v: 1 });

    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  it("refuses a state-parent swap before staging without touching external state", () => {
    const state = join(home, "state");
    const external = join(home, "external");
    const displaced = join(home, "displaced-state");
    mkdirSync(state);
    mkdirSync(external);
    process.env["SYPI_CODING_AGENT_DIR"] = state;
    const path = join(state, "s.json");

    expect(() =>
      updateJsonState(path, V_SCHEMA, { v: 0 }, () => {
        renameSync(state, displaced);
        symlinkSync(external, state);
        return { v: 1 };
      }),
    ).toThrow("state parent changed during write");

    expect(readdirSync(external)).toEqual([]);
  });
});

describe("core/state concurrent writers (cross-process lock)", () => {
  it("does not clobber under real concurrent updateJsonState writers", async () => {
    const path = join(home, "concurrent.json");
    const modUrl = new URL("../src/core/state.ts", import.meta.url).href;
    const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
    const keys = ["k0", "k1", "k2", "k3", "k4", "k5", "k6", "k7"];
    const script = [
      'const { Type } = await import("typebox");',
      "const { updateJsonState } = await import(process.env.MOD_URL);",
      "const schema = Type.Record(Type.String(), Type.Number());",
      "updateJsonState(process.env.STATE_PATH, schema, {}, (cur) => ({ ...cur, [process.env.KEY]: 1 }));",
    ].join("\n");

    await Promise.all(
      keys.map((key) =>
        execFileAsync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
          cwd: repoRoot,
          env: { ...process.env, MOD_URL: modUrl, STATE_PATH: path, KEY: key },
        }),
      ),
    );

    const final: unknown = JSON.parse(readFileSync(path, "utf8"));
    expect(Object.keys(final as Record<string, number>).toSorted()).toEqual(keys);
    // No torn write and no residue survived the contention.
    const leftovers = readdirSync(dirname(path)).filter(
      (f) => f.endsWith(".tmp") || f.endsWith(".lock"),
    );
    expect(leftovers).toEqual([]);
  }, 30_000);
});
