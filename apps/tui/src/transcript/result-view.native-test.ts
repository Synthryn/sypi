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
import { copyResultToTerminal } from "./result-clipboard.ts";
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

async function readableDiff(columns: number, longContent = `${"x".repeat(180)} reachable-tail-💎`) {
  const patch = [
    "--- 資料/a-very-long-retained-file-name.txt",
    "+++ 資料/a-very-long-retained-file-name.txt",
    "@@ -1 +1,60 @@",
    "-old first",
    ...Array.from({ length: 60 }, (_, index) => `+first ${index + 1} ${longContent}`),
    "@@ -80 +100 @@",
    "-old last",
    "+new last 💎",
  ].join("\n");
  const shell = createRuntimeClientShell(snapshot(), async () => {}, false, undefined, "full");
  shell.draft.setValue("preserved diff draft");
  const writes: string[] = [];
  const view = createResultView(
    {
      async getSessionOriginal() {
        return {
          status: "available",
          text: JSON.stringify({ result: { diff: patch } }),
          truncated: false,
        };
      },
    },
    () => "work",
    shell.composerId,
    (text) =>
      copyResultToTerminal(
        text,
        {
          routeId: "direct",
          routeGeneration: "1",
          observedAt: "0",
          topology: [
            { kind: "terminal", name: "terminal", version: null, configurationHash: null },
          ],
        },
        (bytes) => {
          const osc = Buffer.from(bytes).toString();
          assert.ok(osc.startsWith("\x1b]52;c;"));
          assert.ok(osc.endsWith("\x07"));
          assert.match(osc.slice(7, -1), /^[A-Za-z0-9+/=]*$/u);
          writes.push(Buffer.from(osc.slice(7, -1), "base64").toString());
          return true;
        },
      ),
  );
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
    viewport: { columns, rows: 36 },
    actions: { ...shell.actions, ...view.actions },
  });
  const entry = snapshot().transcript[0];
  assert.ok(entry);
  await view.show(entry);
  await renderer.user.idle();
  async function click(name: string) {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
      true,
    );
    await renderer.user.idle();
  }
  return {
    renderer,
    click,
    patch,
    writes,
    shell,
    dispose() {
      assert.equal(renderer.dispose().ok, true);
      unsub.forEach((off) => off());
      source.dispose();
      view.dispose();
      shell.source.dispose();
    },
  };
}

for (const [width, mode] of [
  [160, "side-by-side"],
  [64, "unified"],
] as const) {
  void test(`retained diff at ${width} columns keeps long content and composer reachable`, async () => {
    const fixture = await readableDiff(width);
    const { renderer, click, shell } = fixture;
    try {
      assert.match(renderer.screen.captureText(), new RegExp(mode, "u"));
      assert.match(renderer.screen.captureText(), /first 1/u);
      if (width === 160) {
        assert.ok(renderer.screen.getByRole("region", { name: "old removed line" }));
        assert.ok(
          renderer.accessibility.nodes.some(
            (node) => node.role === "region" && node.name === "new added line",
          ),
        );
      }
      const dialog = renderer.screen.getByRole("dialog", { name: "Tool result" });
      const placement = renderer.native.applied.geometry?.placements.find(
        (entry) => entry.node === dialog.nodeId,
      );
      assert.ok(placement);
      assert.ok(
        placement.contentRect.height <= 32,
        "result leaves composer rows outside its surface",
      );
      assert.ok(renderer.screen.getByRole("button", { name: "Close result" }));
      // Repeated horizontal pages are driven by the source width, not a retry count.
      for (let column = 0; column < 240; column += width === 160 ? 62 : 46) {
        if (renderer.screen.captureText().includes("reachable-tail-💎")) break;
        await click("Right");
      }
      assert.match(renderer.screen.captureText(), /reachable-tail-💎/u);
      await click("Next hunk");
      await click("Next hunk");
      assert.match(renderer.screen.captureText(), /patch line 65/u);
      await click("Close result");
      assert.equal(renderer.screen.queryFocused(), shell.composerId);
      assert.equal(shell.draft.snapshot.value, "preserved diff draft");
    } finally {
      fixture.dispose();
    }
  });
  void test(`retained wide diff at ${width} columns reaches its tail`, async () => {
    const fixture = await readableDiff(width, `${"界".repeat(100)}TAIL`);
    const { renderer, click } = fixture;
    try {
      assert.doesNotMatch(renderer.screen.captureText(), /TAIL/u);
      for (let column = 0; column < 220; column += width === 160 ? 62 : 46) {
        if (renderer.screen.captureText().includes("TAIL")) break;
        await click("Right");
      }
      assert.match(renderer.screen.captureText(), /TAIL/u);
    } finally {
      fixture.dispose();
    }
  });
}

void test("retained diff navigates hunks by keyboard and pointer", async () => {
  const fixture = await readableDiff(160);
  const { renderer, click } = fixture;
  try {
    const diff = renderer.screen.getByRole("list", { name: "File edit diff" });
    assert.equal((await renderer.user.clickTarget(diff)).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "]" })).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /patch line 3/u);
    assert.equal((await renderer.user.keyboard({ key: "]" })).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /new last 💎/u);
    await click("Previous hunk");
    assert.match(renderer.screen.captureText(), /patch line 3/u);
    await click("Next hunk");
    assert.match(renderer.screen.captureText(), /patch line 65/u);
  } finally {
    fixture.dispose();
  }
});

void test("retained diff preserves patch location across layout switches and resize", async () => {
  const fixture = await readableDiff(160);
  const { renderer, click } = fixture;
  try {
    await click("Next hunk");
    await click("Next hunk");
    for (const button of ["Use unified", "Use side-by-side"]) {
      await click(button);
      assert.match(renderer.screen.captureText(), /patch line 65/u);
      assert.match(renderer.screen.captureText(), /new last 💎/u);
    }
    assert.equal((await renderer.user.resize({ columns: 64, rows: 36 })).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /unified · patch line 65/u);
    assert.match(renderer.screen.captureText(), /new last 💎/u);
    assert.equal((await renderer.user.resize({ columns: 160, rows: 36 })).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /side-by-side · patch line 65/u);
  } finally {
    fixture.dispose();
  }
});

void test("retained diff copies exact patch and selected new hunk source through OSC 52", async () => {
  const fixture = await readableDiff(160);
  const { renderer, click, writes, patch } = fixture;
  try {
    await click("Copy patch");
    assert.deepEqual(writes, [patch]);
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.deepEqual(writes, [patch, patch]);
    assert.match(renderer.screen.captureText(), /acceptance unconfirmed/u);
    await click("Next hunk");
    await click("Next hunk");
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("list", { name: "File edit diff" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    const region = renderer.screen.getByRole("region", { name: "new added line" });
    const rect = renderer.native.applied.geometry?.placements.find(
      (entry) => entry.node === region.nodeId,
    )?.contentRect;
    assert.ok(rect);
    const spans = renderer.textSelection.frame?.spans.filter(
      (span) =>
        span.selectable !== false &&
        span.row >= rect.row &&
        span.row < rect.row + rect.height &&
        span.column >= rect.column &&
        span.column < rect.column + rect.width,
    );
    assert.ok(spans?.length, "new source region has selectable native spans");
    const first = spans[0];
    const last = spans.at(-1);
    assert.ok(first && last);
    assert.equal(
      (
        await renderer.user.pointer({
          column: first.column,
          row: first.row,
          action: "press",
          button: "primary",
        })
      ).ok,
      true,
    );
    assert.equal(
      (
        await renderer.user.pointer({
          column: last.column + last.width - 1,
          row: last.row,
          action: "move",
          button: "primary",
        })
      ).ok,
      true,
    );
    assert.equal(
      (
        await renderer.user.pointer({
          column: last.column + last.width - 1,
          row: last.row,
          action: "release",
          button: "primary",
        })
      ).ok,
      true,
    );
    assert.equal(renderer.textSelection.copy(), "new last 💎");
    await click("Copy new hunk source");
    assert.deepEqual(writes, [patch, patch, "new last 💎"]);
    await click("Use unified");
    await click("Copy new hunk source");
    assert.deepEqual(writes, [patch, patch, "new last 💎", "new last 💎"]);
  } finally {
    fixture.dispose();
  }
});

void test("retained diff clipboard rejects unavailable and oversized writes", async () => {
  const route = {
    routeId: "direct",
    routeGeneration: "1",
    observedAt: "0",
    topology: [
      { kind: "terminal" as const, name: "terminal", version: null, configurationHash: null },
    ],
  };
  assert.match(await copyResultToTerminal("source", route, () => false), /nothing copied/u);
  let writes = 0;
  assert.match(
    await copyResultToTerminal("x".repeat(4_194_305), route, () => {
      writes++;
      return true;
    }),
    /nothing copied/u,
  );
  assert.equal(writes, 0);
  let permitted = "";
  assert.match(
    await copyResultToTerminal("source 💎", route, (bytes) => {
      permitted = Buffer.from(bytes).toString();
      return true;
    }),
    /acceptance unconfirmed/u,
  );
  assert.equal(permitted, `\x1b]52;c;${Buffer.from("source 💎").toString("base64")}\x07`);
});
