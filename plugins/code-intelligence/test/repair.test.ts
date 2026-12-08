import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, type Limits } from "../src/limits.ts";
import { SyntaxRepair, type RepairHost } from "../src/repair.ts";
import { digest, type Write } from "../src/rewrite.ts";
import { bracketBreak } from "../src/scan.ts";

const GOOD = ["export function f(a: number) {", "  const x = a + 1;", "  return x;", "}", ""].join(
  "\n",
);
const BROKEN = [
  "export function f(a: number) {",
  "  const x = (a + 1;",
  "  return x;",
  "}",
  "",
].join("\n");
const FIXED = [
  "export function f(a: number) {",
  "  const x = (a + 1) * 2;",
  "  return x;",
  "}",
  "",
].join("\n");
const on: Limits = { ...DEFAULT_LIMITS, syntaxRepair: true };
const scope = { sessionId: "s", runId: "r" } as never;
const edit = (path: string) =>
  ({
    kind: "edit",
    callId: "c",
    path,
    expectedRevision: "r",
    replacement: "",
  }) as never;

let root = "";
let serial = 0;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-repair-")));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.ts"), GOOD);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A fast model answering `reply` (or not called at all), and a host that writes as the real one does. */
const fake = (reply: string) => {
  const asked: string[] = [];
  const writes: Write[] = [];
  const host: RepairHost = {
    ask: (prompt) => {
      asked.push(prompt);
      return Promise.resolve(reply);
    },
    write: (write) => {
      const file = join(root, write.path);
      const text = readFileSync(file, "utf8");
      if (digest(text) !== write.expectedDigest) throw new Error("digest");
      writeFileSync(
        file,
        write.oldText === undefined
          ? write.newText
          : text.replace(write.oldText, () => write.newText),
      );
      writes.push(write);
      return Promise.resolve();
    },
  };
  return { asked, writes, host };
};
/** The agent's edit: the hook before it, the file changing, then the run's next request. */
const edited = async (limits: Limits, after: string, host: RepairHost) => {
  const repair = new SyntaxRepair(root, { directory: undefined });
  repair.before(scope, edit("src/a.ts"), limits);
  writeFileSync(join(root, "src/a.ts"), after);
  return repair.note(scope, `req${String(++serial)}`, limits, host, new AbortController().signal);
};
const fence = (text: string) => `Here:\n\`\`\`ts\n${text}\n\`\`\``;

describe("syntax repair after an edit", () => {
  it("repairs a new break with the model's fix and reports it", async () => {
    const { asked, writes, host } = fake(fence("  const x = (a + 1) * 2;"));
    const note = await edited(on, BROKEN, host);
    expect(readFileSync(join(root, "src/a.ts"), "utf8")).toBe(FIXED);
    expect(asked).toHaveLength(1);
    expect(writes).toHaveLength(1);
    expect(note).toContain("Repaired syntax at src/a.ts:2");
  });

  it("rejects a fix that only undoes the edit and reports the break", async () => {
    const { writes, host } = fake(fence("  const x = a + 1;"));
    const note = await edited(on, BROKEN, host);
    expect(readFileSync(join(root, "src/a.ts"), "utf8")).toBe(BROKEN);
    expect(writes).toEqual([]);
    expect(note).toContain("Syntax break introduced by your edit at src/a.ts:2");
    expect(note).toContain("undid your edit");
  });

  it("rejects a fix that still does not parse", async () => {
    const { writes, host } = fake(fence("  const x = ((a + 1;"));
    const note = await edited(on, BROKEN, host);
    expect(readFileSync(join(root, "src/a.ts"), "utf8")).toBe(BROKEN);
    expect(writes).toEqual([]);
    expect(note).toContain("still did not parse");
  });

  it("makes no model call for an edit that stays valid", async () => {
    const { asked, host } = fake(fence("x"));
    const note = await edited(on, GOOD.replace("a + 1", "a + 2"), host);
    expect(asked).toEqual([]);
    expect(note).toBe("");
  });

  it("makes no model call when the setting is off, even on a break", async () => {
    const { asked, host } = fake(fence("x"));
    const note = await edited(DEFAULT_LIMITS, BROKEN, host);
    expect(DEFAULT_LIMITS.syntaxRepair).toBe(false);
    expect(asked).toEqual([]);
    expect(note).toBe("");
  });

  it("reports a break over the region limit without asking the model", async () => {
    const { asked, host } = fake(fence("x"));
    const big = GOOD.replace("  return x;", "  const y = [\n".repeat(5) + "  return x;");
    const note = await edited({ ...on, syntaxRepairMaxLines: 2 }, big, host);
    expect(asked).toEqual([]);
    expect(note).toContain("syntaxRepairMaxLines");
  });
});

describe("bracket scanner", () => {
  it("finds a bracket that never closes and ignores brackets in strings and comments", () => {
    expect(bracketBreak("go", 'x := f(")")\n// (\nfunc g() {\n')).toBe(3);
    expect(bracketBreak("go", "func g() {\n}\n")).toBeUndefined();
  });
});
