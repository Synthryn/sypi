import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AddressError,
  lineRange,
  type AddressRun,
} from "../../../../packages/runtime/src/addresses/types.ts";
import { parseMetaAddress } from "../../../../packages/protocol/src/meta-address.ts";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { createAddressRuntime } from "../../../../packages/runtime/src/addresses/index.ts";
import { createArtifactStore } from "../../../../packages/runtime/src/addresses/kinds-runtime.ts";
import { AgentInbox } from "../../../../packages/runtime/src/addresses/kinds-session.ts";

const ten = Array.from({ length: 10 }, (_, index) => `l${index + 1}`).join("\n");

const selected = (token: string, text: string): string => {
  const parsed = parseMetaAddress(`@out/a${token}`);
  if (!parsed.ok) throw new Error(parsed.error);
  return lineRange(text, parsed.address.range);
};

describe("line selection", () => {
  it("picks lines for every selector form", () => {
    expect(selected(":3", ten)).toBe("l3");
    expect(selected(":2-4", ten)).toBe("l2\nl3\nl4");
    expect(selected(":8+2", ten)).toBe("l8\nl9");
    expect(selected(":9-", ten)).toBe("l9\nl10");
    expect(selected(":-2", ten)).toBe("l9\nl10");
  });

  it("takes the whole text for a tail longer than the text, and clamps an end past it", () => {
    expect(selected(":-50", "a\nb\nc\n")).toBe("a\nb\nc");
    expect(selected(":2-99", "a\nb\nc")).toBe("b\nc");
  });

  it("merges overlapping and touching parts in text order and marks gaps", () => {
    expect(selected(":1-4,3-6", ten)).toBe("l1\nl2\nl3\nl4\nl5\nl6");
    expect(selected(":1-3,4", ten)).toBe("l1\nl2\nl3\nl4");
    expect(selected(":9,1-2", ten)).toBe("l1\nl2\n[… 6 lines skipped]\nl9");
    expect(selected(":1-12,-15", ten)).toBe(ten);
  });

  it("gives :raw the verbatim lines with no skip notes, in either order", () => {
    expect(selected(":raw:1,9", ten)).toBe("l1\nl9");
    expect(selected(":1,9:raw", ten)).toBe("l1\nl9");
    expect(selected(":raw", ten)).toBe(ten);
  });

  it("refuses a part that starts past the end, naming the line count", () => {
    expect(() => selected(":11", ten)).toThrow(AddressError);
    expect(() => selected(":50-", ten)).toThrow("the text has 10 lines");
    expect(() => selected(":1,50", ten)).toThrow("line 50 is past the end");
  });
});

const owner: ManagedFileOwnerPort = {
  isRevoked: () => false,
  isRevokedNow: () => false,
  requestEdit: async () => undefined,
  requestWrite: async () => ({ approved: false }) as never,
};

function zip(entries: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text);
    const packed = deflateRawSync(data);
    const label = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(label.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(label.length, 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, label, packed);
    directory.push(entry, label);
    offset += local.length + label.length + packed.length;
  }
  const listed = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, listed, end]);
}

function tar(entries: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, text] of Object.entries(entries)) {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write("0000644\0", 100);
    header.write(`${Buffer.byteLength(text).toString(8).padStart(11, "0")}\0`, 124);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write("        ", 148);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(
      header,
      Buffer.from(text),
      Buffer.alloc((512 - (Buffer.byteLength(text) % 512)) % 512),
    );
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

describe("plain file selectors through the read tool", () => {
  let temporary = "";
  let tools: Awaited<ReturnType<typeof createManagedFileTools>>;
  let cleanup: (() => Promise<void>) | undefined;
  let calls = 0;
  const read = async (path: string) => tools.read({ callId: `call-${(calls += 1)}`, path });
  const text = async (path: string): Promise<string> => {
    const result = await read(path);
    if (result.status !== "completed" || !("text" in result))
      throw new Error(JSON.stringify(result));
    return result.text;
  };
  const refusal = async (path: string): Promise<string> => {
    const result = await read(path);
    if (result.status !== "rejected") throw new Error(`not refused: ${JSON.stringify(result)}`);
    return result.reason;
  };

  beforeAll(async () => {
    temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-file-selectors-"));
    const workspace = join(temporary, "workspace");
    mkdirSync(workspace);
    writeFileSync(join(workspace, "lines.txt"), `${ten}\n`);
    writeFileSync(join(workspace, "v:2.txt"), "colon one\ncolon two\n");
    const items = Array.from({ length: 120 }, (_, id) => ({
      id,
      tag: id % 2 === 0 ? "even" : "odd",
    }));
    writeFileSync(join(workspace, "data.json"), JSON.stringify({ name: "demo", items }));
    const db = new DatabaseSync(join(workspace, "app.db"));
    db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, age INTEGER)");
    db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)");
    const insert = db.prepare("INSERT INTO users (name, age) VALUES (?, ?)");
    for (const [name, age] of [
      ["ann", 41],
      ["bob", 25],
      ["cy", 33],
      ["dee", 52],
      ["eli", 19],
    ] as const)
      insert.run(name, age);
    db.close();
    writeFileSync(
      join(workspace, "bundle.zip"),
      zip({ "docs/readme.md": "hello zip\nsecond\n", "top.txt": "top\n" }),
    );
    writeFileSync(
      join(workspace, "pack.tar.gz"),
      gzipSync(tar({ "src/main.ts": "export {};\n", "notes.txt": "n1\nn2\nn3\n" })),
    );
    const store = join(temporary, "artifacts");
    mkdirSync(store, { mode: 0o700 });
    const journal = await openJournal(join(temporary, "journal.sqlite"));
    const scope: JournalScope = {
      identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
      clientId: "c",
      submissionId: "sub",
    };
    await journal.admit({ scope, payload: { text: "go" } });
    const runtime = createAddressRuntime({
      jobs: new JobManager(),
      artifacts: createArtifactStore(() => store),
      docsDirectory: undefined,
      inbox: new AgentInbox(),
      agents: {
        children: () => [],
        peers: () => [],
        clients: () => [],
        retarget: () => "",
        childAgents: () => false,
        stop: () => false,
        wake: async () => "refused" as const,
      },
      sessions: { list: () => [], transcript: async () => undefined },
      history: {
        list: async () => [],
        transcript: async () => undefined,
        own: async () => undefined,
      },
      attachments: { list: async () => undefined },
      plugins: () => [],
    });
    const run = {
      sessionKey: "k",
      sessionId: "s",
      runId: "run",
      profileId: "p",
      writes: false,
      workspaceRoot: workspace,
      settings: [],
      outputs: { list: async () => [], read: async () => undefined },
    } as unknown as AddressRun;
    tools = await createManagedFileTools({
      root: workspace,
      execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c" },
      scope,
      journal,
      owner,
      policy: { grants: [{ id: "all", directory: ".", operations: ["read", "write"] }] },
      addresses: { runtime, run },
    });
    cleanup = async () => {
      await journal.close();
      rmSync(temporary, { recursive: true, force: true });
    };
  });
  afterAll(async () => cleanup?.());

  it("selects lines of a file, raw in either order, and refuses a bad selector with the reason", async () => {
    expect(await text("lines.txt:2-3")).toBe("l2\nl3");
    expect(await text("lines.txt:-2")).toBe("l9\nl10");
    expect(await text("lines.txt:1,9:raw")).toBe("l1\nl9");
    expect(await text("lines.txt:raw:1,9")).toBe("l1\nl9");
    expect(await refusal("lines.txt:0-3")).toContain("lines count from 1");
    expect(await refusal("lines.txt:50")).toContain("the text has 10 lines");
    expect(await text("@./lines.txt:2")).toBe("l2");
  });

  it("does not split a file whose own name has a colon", async () => {
    expect(await text("v:2.txt")).toBe("colon one\ncolon two\n");
  });

  it("queries JSON with paging", async () => {
    expect(await text("data.json?q=.name")).toBe('"demo"');
    expect(await text("data.json?q=.items | length")).toBe("120");
    const first = await text("data.json?q=.items[*].id&limit=3");
    expect(JSON.parse(first.slice(0, first.indexOf("\n["))) as number[]).toEqual([0, 1, 2]);
    expect(first).toContain("[items 0-2 of 120; continue with offset=3]");
    const last = await text("data.json?q=.items[*].id&offset=118&limit=5");
    expect(JSON.parse(last.slice(0, last.indexOf("\n["))) as number[]).toEqual([118, 119]);
    expect(last).toContain("[items 118-119 of 120]");
    expect(await text("data.json?q=.items[-1].tag")).toBe('"odd"');
    expect(await refusal("data.json?q=.nothing")).toContain("matched nothing");
    expect(await refusal("data.json?where=x")).toContain("unknown ?where=");
  });

  it("lists database tables, pages one, filters and orders it", async () => {
    const tables = await text("app.db");
    expect(tables).toContain("users");
    expect(tables).toContain("notes");
    expect(tables).toContain("age");
    const page = await text("app.db:users?limit=2&offset=1&order=id");
    expect(page.split("\n").slice(0, 3)).toEqual([
      "id | name | age",
      "2 | bob | 25",
      "3 | cy | 33",
    ]);
    expect(page).toContain("continue with ?offset=3");
    const filtered = await text("app.db:users?where=age>30&order=age DESC");
    expect(filtered.split("\n").slice(1)).toEqual(["4 | dee | 52", "1 | ann | 41", "3 | cy | 33"]);
    expect(await refusal("app.db:missing")).toContain("missing");
  });

  it("runs a SELECT on the database and refuses anything that writes", async () => {
    expect(await text("app.db?q=SELECT count(*) AS n FROM users")).toBe("n\n5");
    expect(
      await text("app.db?q=WITH t AS (SELECT name FROM users) SELECT name FROM t LIMIT 1"),
    ).toBe("name\nann");
    for (const sql of [
      "DELETE FROM users",
      "INSERT INTO users (name, age) VALUES ('x', 1)",
      "DROP TABLE users",
      "WITH t AS (SELECT 1) DELETE FROM users",
      "SELECT 1; DELETE FROM users",
    ])
      expect(await refusal(`app.db?q=${sql}`)).toMatch(/SELECT|one SQL statement/u);
    expect(await text("app.db?q=SELECT count(*) AS n FROM users")).toBe("n\n5");
  });

  it("lists archive entries and reads one without extracting", async () => {
    for (const archive of ["bundle.zip", "pack.tar.gz"]) {
      const listing = await text(archive);
      expect(listing).toContain(archive === "bundle.zip" ? "docs/readme.md" : "src/main.ts");
    }
    expect(await text("bundle.zip:docs/readme.md")).toBe("hello zip\nsecond\n");
    expect(await text("bundle.zip:docs/readme.md:2")).toBe("second");
    expect(await text("pack.tar.gz:notes.txt:-2")).toBe("n2\nn3");
    expect(await text("bundle.zip:docs/")).toContain("docs/readme.md");
    expect(await text("bundle.zip:docs/")).not.toContain("top.txt");
    expect(await refusal("bundle.zip:absent.txt")).toContain("absent.txt");
  });
});
