import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  importRows,
  pickAll,
} from "../../../../../apps/sypi/src/features/onboarding/import-tree.ts";
import { inMemoryTransfer } from "../../../../../apps/sypi/src/runtime/profile-transfer.ts";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const folder = (): string => {
  const root = mkdtempSync(join(tmpdir(), "sypi-tree-"));
  scratch.push(root);
  return root;
};

const server = (name: string): string =>
  JSON.stringify({
    mcpServers: { [name]: { command: "node", args: ["server.js"] } },
  });

describe("import tree picks", () => {
  it("picking everything takes one server of a name that two tools both define", async () => {
    const home = folder();
    mkdirSync(join(home, ".cursor"), { recursive: true });
    writeFileSync(join(home, ".claude.json"), server("files"));
    writeFileSync(join(home, ".cursor", "mcp.json"), server("files"));
    const read = await inMemoryTransfer({}, undefined, {
      home,
      project: folder(),
    }).scanSources();
    if (!read.ok) throw new Error(read.reason);
    const all = read.value.flatMap((source) => source.items);
    expect(all.filter((item) => item.server?.id === "files")).toHaveLength(2);
    const picked = pickAll(read.value, [], all);
    expect(picked).toHaveLength(1);
    // The same toggle again puts the one picked server back.
    expect(
      pickAll(
        read.value,
        picked,
        all.filter((item) => picked.includes(item.id)),
      ),
    ).toEqual([]);
  });

  it("the everything row leaves out tools other than .codex and .claude", async () => {
    const home = folder();
    mkdirSync(join(home, ".cursor"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".cursor", "mcp.json"), server("cursor-only"));
    writeFileSync(join(home, ".codex", "AGENTS.md"), "Small commits.");
    const read = await inMemoryTransfer({}, undefined, {
      home,
      project: folder(),
    }).scanSources();
    if (!read.ok) throw new Error(read.reason);
    const [first] = importRows(read.value, { open: [], more: {} }, 8);
    expect(first?.kind === "all" ? first.items.map((item) => item.label) : []).toEqual([
      "AGENTS.md",
    ]);
  });
});

describe("scanning one chosen folder", () => {
  it("finds the skills and rules inside that folder and none of the machine's", async () => {
    const home = folder();
    const other = folder();
    mkdirSync(join(home, ".claude", "skills", "mine"), { recursive: true });
    writeFileSync(join(home, ".claude", "skills", "mine", "SKILL.md"), "Mine.");
    mkdirSync(join(other, ".claude", "skills", "theirs"), { recursive: true });
    writeFileSync(join(other, ".claude", "skills", "theirs", "SKILL.md"), "Theirs.");
    writeFileSync(join(other, "AGENTS.md"), "Their rules.");
    const transfer = inMemoryTransfer({}, undefined, {
      home,
      project: folder(),
    });
    const read = await transfer.scanSources(other);
    if (!read.ok) throw new Error(read.reason);
    const items = read.value.flatMap((source) => source.items);
    expect(items.map((item) => item.label).toSorted()).toEqual(["AGENTS.md", "theirs"]);
    expect(items.find((item) => item.label === "theirs")?.path).toBe(
      `${other}/.claude/skills/theirs/SKILL.md`,
    );
  });
});
