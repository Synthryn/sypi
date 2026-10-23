import assert from "node:assert/strict";
import test from "node:test";
import { createAppSource } from "sytui";
import { Stack } from "sytui/ui";
import { testRender } from "@sytui/testing";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { createRuntimeClientShell, type RuntimeClientSnapshot } from "../shell/shell.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
import { createResultView } from "./result-view.tsx";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";

await prepareFullPresentation();
await prepareMinimalPresentation();
function snapshot(): RuntimeClientSnapshot {
  const result = replayEventProjection(
    new TextEncoder().encode(
      JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "results", historyId: "history", sessionId: "session" },
        cursor: "0",
        state: {
          submissions: [],
          completedStreams: [],
          waitingApprovals: [],
          runtime: "quiescent",
        },
        recent: [],
      }) + "\n",
    ),
    [],
  );
  if (result.status !== "applied") throw new Error("invalid result fixture");
  return {
    connection: "connected",
    profile: { id: "work", label: "Work" },
    projection: result.projection,
    transcript: [
      {
        id: "edit",
        kind: "tool",
        status: "completed",
        title: "edit-notes",
        content: "notes.txt · +120 / -1 · collapsed diff",
        original: { submissionId: "request", effectId: "edit-notes" },
      },
    ],
  };
}
for (const mode of ["full", "minimal"] as const) {
  void test(`${mode} retained diff collapses expands paginates and restores the unchanged composer`, async () => {
    const shell = createRuntimeClientShell(snapshot(), async () => {}, false, undefined, mode);
    shell.draft.setValue("unfinished draft");
    const patch = [
      "--- notes.txt",
      "+++ notes.txt",
      "@@ -1,1 +1,120 @@",
      "-old",
      ...Array.from({ length: 120 }, (_, i) => `+new line ${i + 1}`),
    ].join("\n");
    const bytes = Buffer.from(JSON.stringify({ result: { operation: "edit", diff: patch } }));
    let reply: ControlObject = { status: "available", text: bytes.toString(), truncated: false };
    const reads: unknown[] = [];
    let owner: string | undefined = "work";
    const view = createResultView(
      {
        async getSessionOriginal(...args) {
          reads.push(args);
          return reply;
        },
      },
      () => owner,
      shell.composerId,
    );
    shell.setOriginalOpener((entry) => {
      void view.show(entry);
    });
    const source = createAppSource({
      initialState: null,
      render: (_state, context) =>
        Stack({
          direction: "column",
          children: [
            shell.source.render(shell.source.getSnapshot(), context),
            view.source.render(view.source.getSnapshot(), context),
          ],
        }),
    });
    const unsub = [
      shell.source.subscribe(() => source.invalidate()),
      view.source.subscribe(() => source.invalidate()),
    ];
    const renderer = testRender(source, {
      viewport: { columns: 100, rows: 32 },
      actions: { ...shell.actions, ...view.actions },
    });
    async function activate(name: string, keyboard = false) {
      const target = renderer.screen.getByRole("button", { name });
      if (keyboard) {
        for (let n = 0; n < 100 && renderer.screen.queryFocused() !== target.nodeId; n++) {
          assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
        }
        assert.equal(
          renderer.screen.queryFocused(),
          target.nodeId,
          `${name} is keyboard reachable`,
        );
        assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
      } else assert.equal((await renderer.user.clickTarget(target)).ok, true);
      await renderer.user.idle();
    }
    try {
      assert.match(renderer.screen.captureText(), /collapsed diff/u);
      assert.doesNotMatch(renderer.screen.captureText(), /new line 1/u);
      await activate("Expand result edit-notes", mode === "minimal");
      assert.deepEqual(reads, [["request", "edit-notes"]]);
      assert.ok(renderer.screen.getByRole("dialog", { name: "Tool result" }));
      assert.match(renderer.screen.captureText(), /new line 1/u);
      await activate("Next result page", true);
      assert.match(renderer.screen.captureText(), /new line 2[0-9]/u);
      await activate("Previous result page");
      assert.match(renderer.screen.captureText(), /new line 1/u);
      await activate("Close result");
      assert.equal(renderer.screen.queryFocused(), shell.composerId);
      assert.equal(shell.draft.snapshot.value, "unfinished draft");
      reply = { status: "expired" };
      await activate("Expand result edit-notes");
      assert.match(renderer.screen.captureText(), /Original expired/u);
      assert.doesNotMatch(renderer.screen.captureText(), /new line/u);
      assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
      await renderer.user.idle();
      assert.equal(renderer.screen.queryFocused(), shell.composerId);
      reply = { status: "unavailable" };
      await activate("Expand result edit-notes");
      assert.match(renderer.screen.captureText(), /Original unavailable/u);
      assert.doesNotMatch(renderer.screen.captureText(), /empty/u);
      owner = undefined;
      source.invalidate();
      await renderer.user.idle();
      assert.equal(renderer.screen.queryByRole("dialog", { name: "Tool result" }), null);
    } finally {
      assert.equal(renderer.dispose().ok, true);
      unsub.forEach((fn) => fn());
      source.dispose();
      view.dispose();
      shell.source.dispose();
    }
  });
}

void test("truncated original previews stay explicit and range retrieval reconstructs stored UTF-8", async () => {
  const entry = snapshot().transcript[0];
  if (!entry) throw new Error("missing result");
  const bytes = Buffer.from(
    JSON.stringify({ result: { diff: "--- a\n+++ a\n@@ -1 +1 @@\n-old\n+retained 💎" } }),
  );
  const reads: number[] = [];
  const view = createResultView(
    {
      async getSessionOriginal() {
        return { status: "available", text: '{"res', truncated: true, totalBytes: bytes.length };
      },
      async getSessionOriginalRange(_request, _effect, offset, length) {
        reads.push(offset);
        const part = bytes.subarray(offset, offset + Math.min(length, 7));
        return {
          status: "available",
          offset,
          totalBytes: bytes.length,
          base64: part.toString("base64"),
        };
      },
    },
    () => "work",
    "composer",
  );
  const renderer = testRender(view.source, {
    viewport: { columns: 80, rows: 24 },
    actions: view.actions,
  });
  const partial = createResultView(
    {
      async getSessionOriginal() {
        return { status: "available", text: "retained prefix", truncated: true };
      },
    },
    () => "work",
    "composer",
  );
  const preview = testRender(partial.source, {
    viewport: { columns: 80, rows: 24 },
    actions: partial.actions,
  });
  try {
    await view.show(entry);
    await renderer.user.idle();
    assert.ok(reads.length > 1);
    assert.match(renderer.screen.captureText(), /retained 💎/u);
    assert.doesNotMatch(renderer.screen.captureText(), /Truncated/u);
    await partial.show(entry);
    await preview.user.idle();
    assert.match(preview.screen.captureText(), /Truncated stored original preview/u);
    assert.match(preview.screen.captureText(), /retained prefix/u);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    view.dispose();
    assert.equal(preview.dispose().ok, true);
    partial.dispose();
  }
});

void test("credential-bearing edits are protected in the stored original and native diff viewer", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-diff-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const before = "ordinary control\nrefresh_token=opaque123";
  writeFileSync(join(workspace, "notes.txt"), before);
  const journal = await openJournal(join(root, "journal.sqlite"));
  const scope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "edit",
  };
  const store = createOriginalStore({ directory: join(root, "originals"), scope, journal });
  const view = createResultView(
    {
      async getSessionOriginal() {
        const effect = (await journal.readSubmission(scope))?.effects[0];
        assert.ok(effect);
        const text = JSON.stringify(await store.read(effect));
        assert.doesNotMatch(text, /opaque123|opaque456/u);
        return { status: "available", text, truncated: false };
      },
    },
    () => "work",
    "composer",
  );
  const renderer = testRender(view.source, {
    viewport: { columns: 100, rows: 32 },
    actions: view.actions,
  });
  try {
    await journal.admit({ scope, payload: { text: "remove credential" } });
    const tools = await createManagedFileTools({
      root: workspace,
      scope,
      journal,
      originalStore: store,
      execution: { profileId: "work", runId: "run", generation: "g", configRevision: "1" },
      policy: { grants: [{ id: "edit", directory: ".", operations: ["edit"] }] },
      owner: {
        requestEdit: async () => ({ approvalId: "approved" }),
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
    });
    assert.equal(
      (
        await tools.edit({
          callId: "edit-notes",
          path: "notes.txt",
          expectedRevision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
          replacement: "ordinary replacement\npassword=opaque456",
        })
      ).status,
      "completed",
    );
    const entry = snapshot().transcript[0];
    assert.ok(entry);
    await view.show(entry);
    await renderer.user.idle();
    const screen = renderer.screen.captureText();
    assert.doesNotMatch(screen, /opaque123|opaque456/u);
    assert.match(screen, /redacted/u);
    assert.match(screen, /ordinary replacement/u);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    view.dispose();
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test("native transcript distinguishes unknown tool outcomes from confirmed failure", async () => {
  const initial = snapshot();
  const shell = createRuntimeClientShell(
    {
      ...initial,
      transcript: [
        {
          id: "unknown",
          kind: "tool",
          status: "unknown",
          title: "unknown-tool",
          content: "Tool result · outcome unknown",
        },
        {
          id: "failed",
          kind: "tool",
          status: "failed",
          title: "failed-tool",
          content: "Tool result · failed",
        },
      ],
    },
    async () => {},
    false,
    undefined,
    "minimal",
  );
  const renderer = testRender(shell.source, {
    viewport: { columns: 100, rows: 32 },
    actions: shell.actions,
  });
  try {
    await renderer.user.idle();
    const screen = renderer.screen.captureText();
    assert.match(screen, /unknown-tool · outcome unknown/u);
    assert.match(screen, /failed-tool · failed/u);
    assert.doesNotMatch(screen, /unknown-tool · failed/u);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    shell.source.dispose();
  }
});
