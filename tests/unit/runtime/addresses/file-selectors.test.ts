import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
      sessions: {
        list: () => [],
        transcript: async () => undefined,
        search: async () => ({
          hits: [],
          sessions: 0,
          byTool: {},
          byDay: {},
          byModel: {},
          byProject: {},
          truncated: false,
        }),
      },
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

  // Windows file names cannot hold a colon; `tools/windows-paths.test.ts` covers what it refuses.
  it.skipIf(process.platform === "win32")(
    "does not split a file whose own name has a colon",
    async () => {
      expect(await text("v:2.txt")).toBe("colon one\ncolon two\n");
    },
  );

  /** The JSON a read of `data.json?q=...` shows, with a paging footer dropped. */
  const json = async (query: string): Promise<unknown> => {
    const shown = await text(`data.json?q=${query}`);
    return JSON.parse(shown.replace(/\n\[items [^\n]*\]$/u, "")) as unknown;
  };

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
    expect(await refusal("data.json?where=x")).toContain("unknown ?where=");
    // Several outputs page like one array of them.
    const many = await text("data.json?q=.items[] | .id&offset=118&limit=5");
    expect(many).toContain("[items 118-119 of 120]");
  });

  it("filters with select, comparisons and and/or/not", async () => {
    expect(await json(".items[] | select(.id > 116) | .id")).toEqual([117, 118, 119]);
    expect(await json('.items[] | select(.tag == "odd" and .id < 6) | .id')).toEqual([1, 3, 5]);
    expect(
      await json('.items[] | select(.tag == "even" or .id == 1) | .id | select(. < 4)'),
    ).toEqual([0, 1, 2]);
    expect(await json(".items | map(select(.id < 3 | not)) | length")).toBe(117);
    expect(await json(".items | map(select(.id != 0 and .id <= 2) | .id)")).toEqual([1, 2]);
    expect(await refusal("data.json?q=.items[] | select(.id > 500)")).toContain("matched nothing");
  });

  it("maps, iterates and builds arrays and objects", async () => {
    expect(await json(".items[2:4] | map(.id)")).toEqual([2, 3]);
    expect(await json('.items[0] | {n: .id, t: .tag, name: "x", tag}')).toEqual({
      n: 0,
      t: "even",
      name: "x",
      tag: "even",
    });
    expect(await json("[.items[0].id, .items[1].id, 7]")).toEqual([0, 1, 7]);
    expect(await json(". | .[] | type")).toEqual(["string", "array"]);
    expect(await json("{(.name): .items[1].id}")).toEqual({ demo: 1 });
    expect(await json("[.items[] | select(.id < 2) | {id}]")).toEqual([{ id: 0 }, { id: 1 }]);
  });

  it("answers has, keys, length, type, first, last and the alternative operator", async () => {
    expect(await json(". | keys")).toEqual(["items", "name"]);
    expect(await json('has("name")')).toBe(true);
    expect(await json('has("zzz")')).toBe(false);
    expect(await json(".items | has(119)")).toBe(true);
    expect(await json(".items | has(120)")).toBe(false);
    expect(await json(".items | type")).toBe("array");
    expect(await json(".name | length")).toBe(4);
    expect(await json(".items | first | .id")).toBe(0);
    expect(await json(".items | last | .id")).toBe(119);
    expect(await json('.missing // "fallback"')).toBe("fallback");
    expect(await json('.name // "fallback"')).toBe("demo");
    expect(await json("(.items[] | select(.id > 500) | .id) // -1")).toBe(-1);
    expect(await json('(.name | .x)? // "none"')).toBe("none");
    expect(await json(".missing")).toBeNull();
    expect(await json("1 + 2 * 3")).toBe(7);
    expect(await json(".items | length - 20")).toBe(100);
    expect(await json('.name + "!"')).toBe("demo!");
  });

  it("refuses a query it cannot read, a type it cannot index and a runaway one", async () => {
    expect(await refusal("data.json?q=.name | .x")).toContain('cannot index string with "x"');
    expect(await refusal("data.json?q=.items | frobnicate")).toContain("unsupported function");
    expect(await refusal("data.json?q=.items[")).toContain("ends too soon");
    expect(await refusal("data.json?q=.name | has(1)")).toContain("cannot check");
    const ids = ".items[] | .id";
    expect(await refusal(`data.json?q=[((${ids}) + (${ids})) + (${ids})]`)).toContain(
      "too expensive",
    );
  });

  it("counts array subtraction and add against the budget, and never lets ? or // hide a refusal", async () => {
    const big = ".items | . + . | . + . | . + . | . + . | . + .";
    expect(await json(".items | . - . | length")).toBe(0);
    expect(await json(".items | [.[] | [.]] | add | length")).toBe(120);
    expect(await refusal(`data.json?q=${big} | . - .`)).toContain("too expensive");
    expect(await refusal(`data.json?q=${big} | [.[] | [.]] | add`)).toContain("too expensive");
    const ids = ".items[] | .id";
    const runaway = `[((${ids}) + (${ids})) + (${ids})]`;
    expect(await refusal(`data.json?q=(${runaway})?`)).toContain("too expensive");
    expect(await refusal(`data.json?q=(${runaway}) // 0`)).toContain("too expensive");
  });

  it("reads a quoted key after a dot at the start of a term, as jq does", async () => {
    expect(await json('."name"')).toBe("demo");
    expect(await json('{"odd key": 5} | ."odd key"')).toBe(5);
    expect(await json('[{"odd key": 5} | ."odd key", 1]')).toEqual([5, 1]);
  });
});
