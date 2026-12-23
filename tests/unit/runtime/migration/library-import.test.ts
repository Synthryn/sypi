import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readHistoryFile } from "../../../../packages/runtime/src/migration/history/import.ts";
import { toPackedSubmissions } from "../../../../packages/runtime/src/migration/history/packed.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const jsonl = (...lines: unknown[]) => `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
function file(content: string): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-library-import-"));
  roots.push(root);
  const path = join(root, "session.jsonl");
  writeFileSync(path, content);
  return path;
}

const claude = jsonl(
  {
    type: "user",
    uuid: "u1",
    parentUuid: null,
    sessionId: "c1",
    message: { role: "user", content: "hello claude" },
  },
  {
    type: "assistant",
    uuid: "a1",
    parentUuid: "u1",
    sessionId: "c1",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "running" },
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
        { type: "tool_use", id: "t2", name: "Bash", input: { command: "pwd" } },
      ],
    },
  },
  {
    type: "user",
    uuid: "u2",
    parentUuid: "a1",
    sessionId: "c1",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content: "file.txt" }],
    },
  },
);
const codex = jsonl(
  { type: "session_meta", payload: { id: "cx-1", cwd: "/c" } },
  {
    type: "response_item",
    payload: {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "hello codex" }],
    },
  },
  {
    type: "response_item",
    payload: {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "hi there" }],
    },
  },
);
const omp = jsonl(
  { type: "title", v: 1, title: "x" },
  { type: "session", version: 3, id: "o1", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/o" },
  { type: "message", id: "e1", parentId: null, message: { role: "user", content: "hello omp" } },
  {
    type: "message",
    id: "e2",
    parentId: "e1",
    message: { role: "assistant", content: [{ type: "text", text: "omp answers" }] },
  },
);
const dsh = jsonl(
  { type: "session", version: 4, id: "d1", createdAt: 1767225600000, cwd: "/d" },
  {
    type: "user/message",
    data: { source: { kind: "user" }, content: [{ type: "text", text: "hello dsh" }] },
  },
  {
    type: "assistant/message",
    data: { message: { id: "m1", content: [{ type: "text", text: "dsh answers" }] } },
  },
);

const ALL: readonly [string, string, string][] = [
  ["claude-code", claude, "hello claude"],
  ["codex", codex, "hello codex"],
  ["oh-my-pi", omp, "hello omp"],
  ["dsh", dsh, "hello dsh"],
];

describe("library session import", () => {
  for (const [product, text, firstWords] of ALL) {
    it(`reads a ${product} file into stored turns and leaves the source untouched`, async () => {
      const path = file(text);
      const { session } = await readHistoryFile(path, 1 << 20);
      expect(session.product).toBe(product);
      const turns = toPackedSubmissions(session);
      expect(turns[0]?.records[0]).toMatchObject({ kind: "user-message" });
      expect(turns[0]?.records[0]?.contentJson).toContain(firstWords);
      expect(readFileSync(path, "utf8")).toBe(text);
    });
    it(`refuses a malformed ${product} file`, async () => {
      const path = file(`${text.slice(0, 40)}\n{not json\n`);
      await expect(readHistoryFile(path, 1 << 20)).rejects.toThrow("Not a recognised session file");
    });
  }

  it("keeps a call without a result unresolved and never records it as a result", async () => {
    const { session } = await readHistoryFile(file(claude), 1 << 20);
    const records = toPackedSubmissions(session).flatMap((turn) => turn.records);
    expect(records.filter((record) => record.kind === "tool-result")).toHaveLength(1);
    expect(records.map((record) => record.contentJson).join("\n")).toContain(
      "tool call without a recorded result: Bash",
    );
  });

  it("refuses text that is no session at all", async () => {
    await expect(readHistoryFile(file("just words\n"), 1 << 20)).rejects.toThrow(/recognised/u);
  });
});
