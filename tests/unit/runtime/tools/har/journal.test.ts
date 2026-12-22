import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  configureRunTools,
  RunTools,
  runToolsFor,
} from "../../../../../packages/runtime/src/agent/run-tools.ts";
import { createOriginalStore } from "../../../../../packages/runtime/src/artifacts/originals.ts";
import { retainedCall } from "../../../../../packages/runtime/src/sessions/retained-call.ts";
import type { RuntimeCommandExecutionOwner } from "../../../../../packages/runtime/src/sessions/command-execution.ts";
import { openJournal } from "../../../../../packages/runtime/src/storage/journal.ts";
import { createManagedFileTools } from "../../../../../packages/runtime/src/tools/managed-files.ts";
import { TodoStore } from "../../../../../packages/runtime/src/tools/todo.ts";
import { parseHarArguments } from "../../../../../packages/runtime/src/tools/har/tool.ts";

const capture = JSON.stringify({
  log: {
    entries: [
      {
        startedDateTime: "2026-11-22T10:00:00Z",
        time: 10,
        request: { method: "GET", url: "https://example.test/a", headers: [], cookies: [] },
        response: {
          status: 200,
          headers: [],
          cookies: [],
          content: { mimeType: "text/plain", text: "hi" },
        },
        timings: {},
      },
    ],
  },
});

it("journals a har call, keeps its result as the original and reads it back as a card", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-har-journal-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    configureRunTools(journal, new RunTools({ todos: new TodoStore(join(root, "todos")) }));
    const scope = {
      identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
      clientId: "c",
      submissionId: "har",
    };
    await journal.admit({ scope, payload: { text: "har" } });
    const store = createOriginalStore({ directory: join(root, "originals"), scope, journal });
    const policy = { grants: [] };
    const tools = await createManagedFileTools({
      root: workspace,
      scope,
      execution: { profileId: "work", runId: "run", generation: "g", configRevision: "1" },
      policy,
      journal,
      originalStore: store,
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
    });
    const args = parseHarArguments({ op: "list", url: "example" });
    if (!args) throw new Error("arguments rejected");

    expect(await tools.har?.({ callId: "none", args })).toMatchObject({ status: "failed" });

    runToolsFor(journal)?.hars.attach("s", "trace.har", capture);
    const result = await tools.har?.({ callId: "listed", args });
    expect(result).toMatchObject({ status: "completed", operation: "har" });

    const effect = (await journal.readSubmission(scope))?.effects.find(
      (e) => e.effectId === "listed",
    );
    if (!effect) throw new Error("effect missing");
    const value = await store.read(effect);
    if (value === undefined) throw new Error("original missing");
    const none = { retainedOriginal: () => undefined } as unknown as RuntimeCommandExecutionOwner;
    const call = retainedCall(none, {
      value,
      effect,
      scope,
      profileId: "work",
      root: workspace,
      policy,
    });
    expect(call).toMatchObject({ tool: "har", input: { op: "list", filter: { url: "example" } } });
    expect(JSON.parse(call?.output ?? "{}")).toMatchObject({
      matched: 1,
      entries: [{ index: 0, method: "GET", status: 200 }],
    });
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
