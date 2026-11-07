import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";

import type { testRender } from "@sytui/testing";
import { renderView } from "../tests/helpers/react-view.ts";
import { replayEventProjection } from "../packages/protocol/src/event-contract.ts";
import {
  createRuntimeClientShell,
  type RuntimeClientSnapshot,
} from "../apps/tui/src/shell/shell.tsx";
import {
  prepareFullPresentation,
  prepareMinimalPresentation,
} from "../apps/tui/src/presentation/select.ts";
await prepareFullPresentation();
await prepareMinimalPresentation();

const viewport = { columns: 80, rows: 24 };
const trace = {
  version: "streaming-ui-v1",
  steps: [
    { id: "stream-1", kind: "stream", delta: " chunk 1" },
    { id: "type-1", kind: "type", text: "typed:" },
    { id: "stream-2", kind: "stream", delta: " chunk 2" },
    { id: "paste-1", kind: "paste", text: " pasted" },
    { id: "stream-3", kind: "stream", delta: " chunk 3" },
    { id: "type-2", kind: "type", text: "!" },
    { id: "stream-4", kind: "stream", delta: " chunk 4" },
  ] as const,
};

type Presentation = "full" | "minimal";
type Shell = ReturnType<typeof createRuntimeClientShell>;
type Renderer = ReturnType<typeof testRender>;

function snapshot(content: string): RuntimeClientSnapshot {
  const result = replayEventProjection(
    new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
        cursor: "0",
        state: {
          submissions: [
            {
              clientId: "private-user",
              submissionId: "submission-1",
              disposition: "started",
              terminal: null,
              execution: {
                profileId: "profile-1",
                runId: "run-1",
                generation: "generation-1",
                configRevision: "revision-1",
              },
            },
          ],
          completedStreams: [],
          waitingApprovals: [],
          runtime: "active",
        },
        recent: [],
      })}\n`,
    ),
    [],
  );
  assert.equal(result.status, "applied");
  if (result.status !== "applied") throw new Error("fixture projection rejected");
  return {
    connection: "connected",
    profile: { id: "profile-1", label: "Work" },
    projection: result.projection,
    transcript: [
      { id: "answer-1", kind: "assistant", status: "running", title: "assistant", content },
    ],
  };
}

async function settledFrame(shell: Shell, renderer: Renderer): Promise<string> {
  await shell.source.whenIdle();
  assert.equal((await renderer.user.idle()).ok, true);
  return renderer.screen.captureText();
}

function assertRenderedAnswer(renderer: Renderer, frame: string, response: string): void {
  const bounds = renderer.screen.getByRole("document", { name: "SyPi content" }).node?.bounds;
  assert.ok(bounds && bounds.width > 0 && bounds.height > 0, frame);
  const rendered = frame
    .split("\n")
    .slice(bounds.row, bounds.row + bounds.height)
    .map((line) =>
      Array.from(line)
        .slice(bounds.column, bounds.column + bounds.width)
        .join(""),
    )
    .join(" ");
  assert.equal(rendered.replace(/\s+/gu, " ").trim(), response.replace(/\s+/gu, " ").trim(), frame);
}

async function runTrace(presentation: Presentation, run: number) {
  const submissions: Uint8Array[] = [];
  const shell = createRuntimeClientShell(
    snapshot("Answer"),
    async (frame) => {
      submissions.push(frame);
      throw new Error("streaming workload must not submit");
    },
    false,
    undefined,
    presentation,
  );
  let renderer: Renderer | undefined;
  try {
    renderer = renderView(shell.source, { viewport });
    assert.equal(renderer.native.acknowledgement.accepted, true);
    await settledFrame(shell, renderer);

    const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
    assert.ok(editor.nodeId);
    assert.equal((await renderer.user.clickTarget(editor)).ok, true);
    renderer.screen.assertFocus(editor.nodeId);
    await settledFrame(shell, renderer);

    let response = "Answer";
    let draft = "";
    const eventOrder = ["focus"];
    const samples: Array<{
      readonly event: string;
      readonly kind: "update-to-settled-frame" | "input-to-observed-draft";
      readonly elapsedMs: number;
    }> = [];

    for (const step of trace.steps) {
      if (step.kind === "stream") {
        response += step.delta;
        const next = snapshot(response);
        const started = performance.now();
        shell.updateSnapshot(next);
        const frame = await settledFrame(shell, renderer);
        const elapsedMs = performance.now() - started;
        assertRenderedAnswer(renderer, frame, response);
        assert.equal(
          renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          draft,
        );
        if (draft) assert.ok(frame.includes(draft), frame);
        assert.equal(submissions.length, 0);
        samples.push({ event: step.id, kind: "update-to-settled-frame", elapsedMs });
      } else {
        const started = performance.now();
        const input: Awaited<ReturnType<Renderer["user"]["text"]>> =
          step.kind === "type"
            ? await renderer.user.text(step.text)
            : await renderer.user.paste(step.text);
        draft += step.text;
        const frame = await settledFrame(shell, renderer);
        const observedDraft: string | null | undefined = renderer.screen.getByRole("textbox", {
          name: "Message input",
        }).node?.value;
        const elapsedMs = performance.now() - started;
        assert.equal(input.ok, true);
        assert.equal(observedDraft, draft);
        assert.ok(frame.includes(draft), frame);
        assert.equal(submissions.length, 0);
        samples.push({ event: step.id, kind: "input-to-observed-draft", elapsedMs });
      }
      eventOrder.push(step.id);
    }

    return { presentation, run, eventOrder, finalDraft: draft, samples };
  } finally {
    try {
      if (renderer !== undefined) assert.equal(renderer.dispose().ok, true);
    } finally {
      shell.dispose();
    }
  }
}

void test(
  "native streaming workload preserves drafts and records settled frame samples",
  { timeout: 15_000 },
  async () => {
    const expectedOrder = ["focus", ...trace.steps.map(({ id }) => id)];
    const runs: Awaited<ReturnType<typeof runTrace>>[] = [];
    for (const presentation of ["full", "minimal"] as const) {
      for (const run of [1, 2]) {
        const result = await runTrace(presentation, run);
        assert.deepEqual(result.eventOrder, expectedOrder);
        assert.equal(result.finalDraft, "typed: pasted!");
        const first = runs[0];
        if (first) {
          assert.deepEqual(result.eventOrder, first.eventOrder);
          assert.equal(result.finalDraft, first.finalDraft);
        }
        runs.push(result);
      }
    }

    process.stdout.write(
      `${JSON.stringify({
        type: "sypi.e02.streaming-ui",
        syntheticOnly: true,
        trace: {
          version: trace.version,
          steps: trace.steps.length,
          streamUpdates: trace.steps.filter(({ kind }) => kind === "stream").length,
          inputEvents: trace.steps.filter(({ kind }) => kind !== "stream").length,
        },
        environment: {
          node: process.version,
          platform: process.platform,
          architecture: process.arch,
          viewport,
        },
        memory: {
          pid: process.pid,
          source: "process.resourceUsage().maxRSS",
          value: process.resourceUsage().maxRSS,
          unit: "KiB",
          scope: "test process only; no runtime, host, or process-tree aggregation",
        },
        runs: runs.map(({ presentation, run, eventOrder, finalDraft, samples }) => ({
          presentation,
          run,
          eventOrder,
          finalDraftCharacters: finalDraft.length,
          samples,
        })),
      })}\n`,
    );
  },
);
