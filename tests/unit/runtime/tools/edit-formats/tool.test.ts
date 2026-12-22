import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openJournal } from "../../../../../packages/runtime/src/storage/journal.ts";
import { createManagedFileTools } from "../../../../../packages/runtime/src/tools/managed-files.ts";
import { type ManagedFileToolPort } from "../../../../../packages/runtime/src/tools/managed-files/types.ts";
import {
  clearRunEditFormat,
  type EditFormat,
  setRunEditFormat,
} from "../../../../../packages/runtime/src/tools/edit-formats/index.ts";
import { lineHash } from "../../../../../packages/runtime/src/tools/edit-formats/hashline.ts";

const revisionOf = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

async function setup(format: EditFormat, content: string) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-edit-formats-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "notes.txt"), content);
  const journal = await openJournal(join(root, "journal.sqlite"));
  const scope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "edit",
  };
  const execution = {
    profileId: "work",
    runId: `run-${format}`,
    generation: "g",
    configRevision: "1",
  };
  await journal.admit({ scope, payload: { text: "edit" } });
  setRunEditFormat(execution.runId, format);
  const approved: string[] = [];
  const tools = await createManagedFileTools({
    root: workspace,
    scope,
    execution,
    policy: {
      grants: [{ id: "g", directory: ".", operations: ["read" as const, "edit" as const] }],
    },
    journal,
    owner: {
      requestRead: async () => ({ approvalId: "ok" }),
      requestEdit: async (request) => {
        approved.push(request.replacement);
        return { approvalId: "ok" };
      },
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
  });
  return {
    tools,
    approved,
    file: () => readFileSync(join(workspace, "notes.txt"), "utf8"),
    stop: async () => {
      clearRunEditFormat(execution.runId);
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

let calls = 0;
const read = (ctx: { readonly tools: ManagedFileToolPort }) =>
  ctx.tools.read({ callId: `r-${++calls}`, path: "notes.txt" });

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const CONTENT = "one\ntwo\nthree\n";
const edit = (tools: ManagedFileToolPort, replacement: string, text = CONTENT) =>
  tools.edit({
    callId: `c-${++calls}`,
    path: "notes.txt",
    expectedRevision: revisionOf(text),
    replacement,
  });

describe("edit tool under each format", () => {
  it.each([
    ["patch", "@@ -2,1 +2,1 @@\n-two\n+TWO\n"],
    ["hashline", `replace 2#${lineHash("two")}\n+TWO`],
    ["replace", "<<<<<<< SEARCH\ntwo\n=======\nTWO\n>>>>>>> REPLACE"],
    ["whole", "one\nTWO\nthree\n"],
  ] as const)(
    "%s applies its change and shows the approver the full result",
    async (format, payload) => {
      const ctx = await setup(format, CONTENT);
      stops.push(ctx.stop);
      expect(await edit(ctx.tools, payload)).toMatchObject({
        status: "completed",
        operation: "edit",
      });
      expect(ctx.file()).toBe("one\nTWO\nthree\n");
      expect(ctx.approved).toEqual(["one\nTWO\nthree\n"]);
    },
  );

  it.each([
    ["patch", "@@ -1,1 +1,1 @@\n-nothing\n+x\n", /does not apply/u],
    ["hashline", `replace 2#${lineHash("stale")}\n+x`, /line 2 changed/u],
    ["replace", "<<<<<<< SEARCH\nzzz\n=======\nx\n>>>>>>> REPLACE", /not found/u],
  ] as const)(
    "%s refuses a change that does not fit, leaving the file alone",
    async (format, payload, reason) => {
      const ctx = await setup(format, CONTENT);
      stops.push(ctx.stop);
      const result = await edit(ctx.tools, payload);
      expect(result).toMatchObject({ status: "rejected" });
      expect(JSON.stringify(result)).toMatch(reason);
      expect(ctx.file()).toBe(CONTENT);
      expect(ctx.approved).toEqual([]);
    },
  );

  it("refuses a stale revision before applying any format", async () => {
    const ctx = await setup("patch", CONTENT);
    stops.push(ctx.stop);
    const result = await edit(ctx.tools, "@@ -2,1 +2,1 @@\n-two\n+TWO\n", "an older version\n");
    expect(result).toMatchObject({ status: "stale", revision: revisionOf(CONTENT) });
    expect(ctx.file()).toBe(CONTENT);
  });

  it("refuses an edit that changes nothing", async () => {
    const ctx = await setup("replace", CONTENT);
    stops.push(ctx.stop);
    const result = await edit(ctx.tools, "<<<<<<< SEARCH\ntwo\n=======\ntwo\n>>>>>>> REPLACE");
    expect(JSON.stringify(result)).toMatch(/no change/u);
  });

  it("reads show hashed lines only under hashline", async () => {
    const hashed = await setup("hashline", CONTENT);
    const plain = await setup("patch", CONTENT);
    stops.push(hashed.stop, plain.stop);
    expect(await read(hashed)).toMatchObject({
      text: `1#${lineHash("one")}|one\n2#${lineHash("two")}|two\n3#${lineHash("three")}|three\n`,
    });
    expect(await read(plain)).toMatchObject({ text: CONTENT });
  });
});
