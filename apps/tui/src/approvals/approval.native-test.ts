import assert from "node:assert/strict";
import test from "node:test";

import type { NativeFrameCell } from "@sytui/host-node";
import { Panel } from "@sytui/react";
import { jsx } from "@sytui/react/jsx-runtime";
import type { testRender } from "@sytui/testing";
import { createElement, useState } from "react";
import type { UIActionContext, UIActionHandler } from "sytui";
import {
  baseCommandId,
  dispatchRefused,
  mountNode,
  mountView,
  mountedAction,
  liveCommandIds,
  type ActionObserver,
} from "../../../../tests/helpers/action-spy.ts";
import { renderNode, renderView } from "../../../../tests/helpers/react-view.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcNotification } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application.ts";
import { createClientWorkspace } from "../app/client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
import { createFileApprovalView } from "./approval.tsx";
import { createMcpApprovalView } from "./mcp-approval.tsx";
import type { McpApproval } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { GrantSelector } from "../../../../packages/runtime/src/permissions/grants.ts";
await prepareFullPresentation();

type TestRenderer = ReturnType<typeof testRender>;
type ClickResult = Awaited<ReturnType<TestRenderer["user"]["clickTarget"]>>;

function assertAction(result: ClickResult, commandId: string): void {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.received.join(", ")}`);
  assert.equal(result.value.route, "pointer");
  assert.equal(baseCommandId(result.value.command?.commandId), commandId);
  assert.equal(result.value.pointer?.activated, true);
}

function visibleButton(renderer: TestRenderer, name: string) {
  const match = renderer.screen.getByRole("button", { name });
  assert.ok(match.node?.bounds, `${name} must have visible cell bounds`);
  assert.ok(match.node.bounds.width > 0 && match.node.bounds.height > 0);
  return match;
}

function wrappedRowsFrom(
  rows: readonly string[],
  firstRow: number,
  firstColumn: number,
  expected: string,
): readonly string[] | null {
  let expectedIndex = 0;
  const visibleRows: string[] = [];
  for (
    let rowIndex = firstRow;
    rowIndex < rows.length && expectedIndex < expected.length;
    rowIndex += 1
  ) {
    if (rowIndex > firstRow && expected.startsWith(" ", expectedIndex)) expectedIndex += 1;
    const visibleRow =
      rowIndex === firstRow ? (rows[rowIndex]?.slice(firstColumn) ?? "") : (rows[rowIndex] ?? "");
    visibleRows.push(visibleRow);
    for (const character of visibleRow) {
      if (expectedIndex === expected.length) break;
      const codePoint = expected.codePointAt(expectedIndex);
      if (codePoint === undefined) return null;
      const expectedCharacter = String.fromCodePoint(codePoint);
      if (expectedCharacter !== character) return null;
      expectedIndex += expectedCharacter.length;
    }
  }
  return expectedIndex === expected.length ? visibleRows : null;
}

// Rows are read inside the card border. Words wrap at spaces, so a field may start on one row and continue on the next; the first
// word may also occur earlier in the frame, so every anchor is tried until one spells the field.
function visibleWrappedTextRows(frame: string, expected: string): readonly string[] {
  const rows = frame.split(/\r?\n/u).map((row) =>
    row
      .replace(/^\s*│/u, "")
      .replace(/│\s*$/u, "")
      .trim(),
  );
  const firstSpace = expected.indexOf(" ");
  const prefix = expected.slice(0, Math.min(14, firstSpace < 0 ? expected.length : firstSpace));
  for (let row = 0; row < rows.length; row += 1) {
    const text = rows[row] ?? "";
    for (
      let column = text.indexOf(prefix);
      column >= 0;
      column = text.indexOf(prefix, column + 1)
    ) {
      const visible = wrappedRowsFrom(rows, row, column, expected);
      if (visible) return visible;
    }
  }
  assert.fail(`visible text must include ${expected}`);
}

async function press(
  renderer: TestRenderer,
  key: string,
): Promise<{ readonly commandId: string | null; readonly key: string | null }> {
  const result = await renderer.user.keyboard(key);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.received.join(", ")}`);
  assert.ok((await renderer.user.idle()).ok);
  return {
    commandId: result.value.command?.commandId ?? null,
    key: result.value.command?.key ?? null,
  };
}

void test("pending file approvals keep decisions and disclosure reachable", async (testContext) => {
  const replacementLines = Array.from(
    { length: 18 },
    (_, index) =>
      `const approved${String(index + 1).padStart(2, "0")} = "replace-${String(index + 1).padStart(2, "0")}";`,
  );
  const approval: PrivateRuntimeApproval = {
    approvalId: "approval-current",
    approvalBinding: "binding-current",
    operation: "replace",
    principal: { kind: "model", provider: "responses", model: "synthetic-model" },
    grantId: "grant-current",
    execution: {
      profileId: "profile-approval",
      runId: "run-7",
      generation: "generation-2",
      configRevision: "config-r1",
    },
    path: "src/pending-note.md",
    resourcePath: "/Users/dev/Projects/sypi/workspaces/approval-review/src/pending-note.md",
    expectedRevision: `sha256:${"0123456789abcdef".repeat(4)}`,
    replacementDigest: `sha256:${"fedcba9876543210".repeat(4)}`,
    replacement: replacementLines.join("\n"),
  };
  const nextApproval: PrivateRuntimeApproval = {
    ...approval,
    approvalId: "approval-next",
    approvalBinding: "binding-next",
    execution: {
      profileId: "profile-next",
      runId: "run-next",
      generation: "generation-next",
      configRevision: "config-next",
    },
    path: "src/another-note.txt",
    resourcePath: "/workspace/next/another-note.txt",
    replacement: "const nextApproval = true;",
  };
  let currentApproval = approval;
  const decisions: string[] = [];
  const view = createFileApprovalView(
    { approval, status: "", pendingDecision: false },
    {
      approve: () => decisions.push(`approve:${currentApproval.approvalId}`),
      deny: () => decisions.push(`deny:${currentApproval.approvalId}`),
    },
  );
  let detailsNodeId: string | null = null;
  const renderer = renderView(view.source, { viewport: { columns: 100, rows: 28 } });

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 100);
    assert.equal(renderer.native.applied.rows, 28);

    const details = renderer.screen.getByRole("region", { name: "approval details" });
    detailsNodeId = details.nodeId;
    assert.ok(detailsNodeId);
    const detailsPlacement = () => {
      const placement = renderer.native.applied.geometry?.placements.find(
        (candidate) => candidate.node === detailsNodeId,
      );
      assert.ok(placement, "native applied geometry must include approval details");
      return placement;
    };
    const captureCompactFrame = () => {
      const placement = detailsPlacement();
      return {
        frame: renderer.screen.captureText(),
        contentRect: placement.contentRect,
        scrollExtent: placement.scrollExtent,
        scrollOffset: placement.scrollOffset,
      };
    };
    for (
      let attempt = 0;
      attempt < 4 && renderer.screen.queryFocused() !== details.nodeId;
      attempt += 1
    ) {
      const focused = await renderer.user.keyboard("Tab");
      assert.ok(focused.ok);
      assert.ok((await renderer.user.idle()).ok);
    }
    renderer.screen.assertFocus(details.nodeId);

    const wideFrames = [renderer.screen.captureText()];
    for (let step = 0; step < 64 && !wideFrames.at(-1)?.includes("approved18"); step += 1) {
      await press(renderer, "ArrowDown");
      wideFrames.push(renderer.screen.captureText());
    }
    const wideDisclosure = wideFrames.join("\n");
    assert.ok(
      wideDisclosure.includes("approved18"),
      "the replacement tail must be reachable at 100x28",
    );
    assert.ok(wideDisclosure.includes(approval.resourcePath));
    assert.ok(wideDisclosure.includes(approval.path));
    assert.ok(wideDisclosure.includes(approval.execution.profileId));
    assert.ok(wideDisclosure.includes(approval.execution.runId));
    assert.ok(wideDisclosure.includes(approval.execution.generation));
    assert.ok(wideDisclosure.includes(approval.execution.configRevision));
    assert.ok(wideDisclosure.includes(approval.expectedRevision));
    assert.ok(wideDisclosure.includes(approval.replacementDigest));
    for (const line of replacementLines) assert.ok(wideDisclosure.includes(line));

    assert.ok(wideDisclosure.includes("Operation: file replacement"));
    assert.ok(wideDisclosure.includes("Principal: admitted model · responses · synthetic-model"));
    visibleButton(renderer, "Approve this file replacement");
    visibleButton(renderer, "Deny this file replacement");

    const resized = await renderer.user.resize({ columns: 40, rows: 20 });
    assert.ok(resized.ok);
    assert.ok((await renderer.user.idle()).ok);
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 20);
    renderer.screen.assertFocus(details.nodeId);
    visibleButton(renderer, "Approve this file replacement");
    visibleButton(renderer, "Deny this file replacement");

    for (let step = 0; step < 64 && detailsPlacement().scrollOffset.rows > 0; step += 1) {
      await press(renderer, "ArrowUp");
    }
    assert.equal(detailsPlacement().scrollOffset.rows, 0);
    const compactFrames = [captureCompactFrame()];
    for (let step = 0; step < 64; step += 1) {
      const current = compactFrames.at(-1);
      assert.ok(current);
      const maxRow = Math.max(0, current.scrollExtent.height - current.contentRect.height);
      if (current.scrollOffset.rows >= maxRow) break;
      await press(renderer, "ArrowDown");
      compactFrames.push(captureCompactFrame());
    }
    const compactBottom = compactFrames.at(-1);
    assert.ok(compactBottom);
    assert.equal(
      compactBottom.scrollOffset.rows,
      Math.max(0, compactBottom.scrollExtent.height - compactBottom.contentRect.height),
      "compact disclosure scan must reach the measured bottom",
    );
    assert.ok(compactBottom.frame.includes("approved18"));
    const compactDisclosure = compactFrames.map(({ frame }) => frame).join("\n");
    const compactRows = new Map<number, string>();
    for (const { frame, contentRect, scrollOffset } of compactFrames) {
      const screenRows = frame.split(/\r?\n/u);
      for (let row = 0; row < contentRect.height; row += 1) {
        const absoluteRow = scrollOffset.rows + row;
        const cells =
          screenRows[contentRect.row + row]?.slice(
            contentRect.column,
            contentRect.column + contentRect.width,
          ) ?? "";
        const visibleCells = cells.trimEnd();
        const previous = compactRows.get(absoluteRow);
        if (previous !== undefined) assert.equal(previous, visibleCells);
        else compactRows.set(absoluteRow, visibleCells);
      }
    }
    const orderedCompactRows = [...compactRows.entries()].toSorted(
      ([left], [right]) => left - right,
    );
    assert.equal(orderedCompactRows.length, compactBottom.scrollExtent.height);
    for (let row = 0; row < compactBottom.scrollExtent.height; row += 1) {
      assert.equal(orderedCompactRows[row]?.[0], row, `native row ${row} must be visible`);
    }
    const compactTextRows = orderedCompactRows.map(([, cells]) => cells);
    for (const field of [
      `File: ${approval.resourcePath}`,
      `Workspace path: ${approval.path}`,
      "Operation: file replacement",
      "Principal: admitted model · responses · synthetic-model",
      `Profile: ${approval.execution.profileId}`,
      `Run: ${approval.execution.runId}`,
      `Generation: ${approval.execution.generation}`,
      `Configuration revision: ${approval.execution.configRevision}`,
      `Current file revision: ${approval.expectedRevision}`,
      `Replacement digest: ${approval.replacementDigest}`,
    ]) {
      const firstSpace = field.indexOf(" ");
      const prefix = field.slice(0, Math.min(12, firstSpace < 0 ? field.length : firstSpace));
      const startRow = compactTextRows.findIndex((row) => row.includes(prefix));
      assert.ok(startRow >= 0, `compact native cells must show ${prefix}`);
      const startColumn = compactTextRows[startRow]?.indexOf(prefix) ?? -1;
      assert.ok(startColumn >= 0);
      let visibleField = (compactTextRows[startRow]?.slice(startColumn) ?? "").trimEnd();
      for (
        let row = startRow + 1;
        row < compactTextRows.length && visibleField.length < field.length;
        row += 1
      ) {
        if (field[visibleField.length] === " ") visibleField += " ";
        visibleField += (compactTextRows[row] ?? "").trim();
      }
      assert.equal(
        visibleField.slice(0, field.length),
        field,
        `compact native cells must preserve the complete field ${field}`,
      );
    }
    const compactFirstLineFrame =
      compactFrames.find(({ frame }) => frame.includes("approved01"))?.frame ?? "";
    const compactFirstLineRows = compactFirstLineFrame.split(/\r?\n/u);
    const firstLineRow = compactFirstLineRows.findIndex((row) => row.includes("approved01"));
    testContext.diagnostic(
      JSON.stringify({
        viewport: { columns: 40, rows: 20 },
        expectedReplacementLine: replacementLines[0],
        visibleRows:
          firstLineRow < 0
            ? compactFirstLineRows.slice(0, 4)
            : compactFirstLineRows.slice(Math.max(0, firstLineRow - 1), firstLineRow + 3),
      }),
    );
    for (const line of replacementLines) {
      const marker = line.match(/approved\d{2}/u)?.[0] ?? line;
      const frame =
        compactFrames.find((candidate) => candidate.frame.includes(marker))?.frame ?? "";
      const rows = frame.split(/\r?\n/u);
      const markerRow = rows.findIndex((row) => row.includes(marker));
      const visibleRows =
        markerRow < 0 ? rows.slice(0, 4) : rows.slice(Math.max(0, markerRow - 1), markerRow + 3);
      assert.ok(
        compactDisclosure.includes(line),
        JSON.stringify({ expectedReplacementLine: line, visibleRows }),
      );
    }

    const beforeBottomDown = detailsPlacement();
    await press(renderer, "ArrowDown");
    const afterBottomDown = detailsPlacement();
    assert.equal(detailsPlacement().scrollOffset.rows, compactBottom.scrollOffset.rows);
    await press(renderer, "ArrowUp");
    const afterBottomUp = detailsPlacement();
    testContext.diagnostic(
      JSON.stringify({
        detailsNodeId,
        nativeGeometry: [beforeBottomDown, afterBottomDown, afterBottomUp].map((placement) => ({
          node: placement.node,
          generation: placement.generation,
          nativeNode: placement.nativeNode,
          contentRect: placement.contentRect,
          scrollExtent: placement.scrollExtent,
          scrollOffset: placement.scrollOffset,
        })),
      }),
    );
    assert.equal(
      detailsPlacement().scrollOffset.rows,
      compactBottom.scrollOffset.rows - 1,
      "one Up after a bottom overscroll attempt must move immediately",
    );

    for (let step = 0; step < 64 && detailsPlacement().scrollOffset.rows > 0; step += 1) {
      await press(renderer, "ArrowUp");
    }
    assert.equal(detailsPlacement().scrollOffset.rows, 0);
    let horizontalRoute = await press(renderer, "ArrowRight");
    for (
      let step = 1;
      step < 80 &&
      detailsPlacement().scrollOffset.columns <
        Math.max(0, detailsPlacement().scrollExtent.width - detailsPlacement().contentRect.width);
      step += 1
    ) {
      horizontalRoute = await press(renderer, "ArrowRight");
    }
    assert.equal(
      detailsPlacement().scrollOffset.columns,
      Math.max(0, detailsPlacement().scrollExtent.width - detailsPlacement().contentRect.width),
    );
    const horizontalFrames = [renderer.screen.captureText()];
    for (
      let step = 0;
      step < 64 &&
      detailsPlacement().scrollOffset.rows <
        Math.max(0, detailsPlacement().scrollExtent.height - detailsPlacement().contentRect.height);
      step += 1
    ) {
      await press(renderer, "ArrowDown");
      horizontalFrames.push(renderer.screen.captureText());
    }
    assert.equal(
      detailsPlacement().scrollOffset.rows,
      Math.max(0, detailsPlacement().scrollExtent.height - detailsPlacement().contentRect.height),
    );
    const compactSuffixes = horizontalFrames.join("\n");
    const revisionSuffix = approval.expectedRevision.slice(-14);
    const digestSuffix = approval.replacementDigest.slice(-14);
    const horizontalCellRows = horizontalFrames
      .flatMap((frame, frameIndex) =>
        frame.split(/\r?\n/u).map((row, rowIndex) => ({ frameIndex, rowIndex, row })),
      )
      .filter(({ row }) =>
        [
          "Current file revision",
          "Replacement digest",
          "sha256:",
          revisionSuffix,
          digestSuffix,
        ].some((needle) => row.includes(needle)),
      )
      .slice(0, 20);
    const horizontalFrameSamples = [0, 8, 16, 32]
      .filter((index) => index < horizontalFrames.length)
      .map((step) => ({
        step,
        rows: horizontalFrames[step]?.split(/\r?\n/u).slice(0, 20) ?? [],
      }));
    const horizontalDiagnostic = JSON.stringify({
      viewport: { columns: 40, rows: 20 },
      route: horizontalRoute,
      appliedScroll: {
        node: detailsPlacement().node,
        offset: detailsPlacement().scrollOffset,
        extent: detailsPlacement().scrollExtent,
        content: detailsPlacement().contentRect,
      },
      expectedRevision: approval.expectedRevision,
      expectedDigest: approval.replacementDigest,
      visibleDigestRows: horizontalCellRows,
      frameSamples: horizontalFrameSamples,
    });
    testContext.diagnostic(horizontalDiagnostic);
    assert.ok(compactSuffixes.includes(approval.resourcePath.slice(-14)), horizontalDiagnostic);
    assert.ok(compactSuffixes.includes(revisionSuffix), horizontalDiagnostic);
    assert.ok(compactSuffixes.includes(digestSuffix), horizontalDiagnostic);

    const approveResult = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this file replacement"),
    );
    assertAction(approveResult, "approval.approve");
    assert.deepEqual(decisions, ["approve:approval-current"]);

    view.update({ approval, status: "Decision pending", pendingDecision: true });
    assert.ok((await renderer.user.idle()).ok);
    for (const name of ["Approve this file replacement", "Deny this file replacement"]) {
      const button = visibleButton(renderer, name);
      assert.equal(button.node?.state.disabled, true);
    }
    await renderer.user.clickTarget(visibleButton(renderer, "Deny this file replacement"));
    assert.deepEqual(decisions, ["approve:approval-current"]);

    const wide = await renderer.user.resize({ columns: 100, rows: 28 });
    assert.ok(wide.ok);
    assert.ok((await renderer.user.idle()).ok);
    assert.equal(renderer.native.applied.columns, 100);
    assert.equal(renderer.native.applied.rows, 28);
    for (const name of ["Approve this file replacement", "Deny this file replacement"]) {
      const button = visibleButton(renderer, name);
      assert.equal(button.node?.state.disabled, true);
    }

    currentApproval = nextApproval;
    view.update({
      approval: {
        ...nextApproval,
        operation: "create",
        expectedRevision: "target-absent",
      },
      status: "",
      pendingDecision: false,
    });
    assert.ok((await renderer.user.idle()).ok);
    const nextFrame = renderer.screen.captureText();
    assert.ok(nextFrame.includes("Operation: file creation"), nextFrame);
    assert.ok(nextFrame.includes("Target state: file must not already exist"), nextFrame);
    assert.ok(nextFrame.includes("Requested new file content"), nextFrame);
    assert.ok(nextFrame.includes("profile-next"), nextFrame);
    assert.ok(nextFrame.includes("run-next"), nextFrame);
    assert.ok(nextFrame.includes("another-note.txt"), nextFrame);
    assert.ok(!nextFrame.includes("pending-note.md"), nextFrame);
    const deny = visibleButton(renderer, "Deny this file creation");
    assert.equal(deny.node?.state.disabled, false);
    const denyResult = await renderer.user.clickTarget(deny);
    assertAction(denyResult, "approval.deny");
    assert.deepEqual(decisions, ["approve:approval-current", "deny:approval-next"]);
  } finally {
    renderer.dispose();
    view.dispose();
  }
});

void test("approval details scroll through the full client workspace", async (testContext) => {
  const replacementLines = Array.from(
    { length: 18 },
    (_, index) =>
      `const approved${String(index + 1).padStart(2, "0")} = "replace-${String(index + 1).padStart(2, "0")}";`,
  );
  const approval: PrivateRuntimeApproval = {
    approvalId: "approval-workspace",
    approvalBinding: "binding-workspace",
    grantId: "grant-workspace",
    execution: {
      profileId: "profile-workspace-approval",
      runId: "run-workspace",
      generation: "generation-workspace",
      configRevision: "config-workspace",
    },
    path: "src/pending-workspace-note.md",
    resourcePath: "/workspace/approval-review/src/pending-workspace-note.md",
    expectedRevision: `sha256:${"0123456789abcdef".repeat(4)}`,
    replacementDigest: `sha256:${"fedcba9876543210".repeat(4)}`,
    replacement: replacementLines.join("\n"),
  };
  const workspaceSnapshotFrame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: {
        runtimeId: "runtime-approval-workspace",
        historyId: "history-approval-workspace",
        sessionId: "session-approval-workspace",
      },
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "private-user",
            submissionId: "submission-approval-workspace",
            disposition: "started",
            execution: approval.execution,
            terminal: null,
          },
        ],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "active",
      },
      recent: [],
    })}\n`,
  );
  const projection = replayEventProjection(workspaceSnapshotFrame, []);
  assert.equal(projection.status, "applied");
  if (projection.status !== "applied") throw new Error("approval workspace snapshot is invalid");
  const workspace = createClientWorkspace({
    initialSnapshotFrame: workspaceSnapshotFrame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: approval.execution.profileId, label: "Approval" },
      projection: projection.projection,
      transcript: [],
    },
    profilePeer: {
      openDraft: () => undefined,
      resolveDraft: () => {
        throw new Error("approval workspace does not open profile drafts");
      },
      hasUnsavedChanges: () => false,
      setAppearanceTheme: () => undefined,
      discardDraft: () => false,
      saveDraft: () => {
        throw new Error("approval workspace does not save profiles");
      },
      createProfile: () => {
        throw new Error("approval workspace does not create profiles");
      },
      saveDraftAsCopy: () => {
        throw new Error("approval workspace does not copy profiles");
      },
    },
    requestResync: () => {
      throw new Error("valid approval workspace snapshot requested resync");
    },
    sendFrame: async () => undefined,
    initialApproval: approval,
  });
  let renderer: TestRenderer | undefined;
  try {
    renderer = renderNode(createElement(workspace.Frame), {
      viewport: { columns: 40, rows: 20 },
      actions: workspace.actions,
    });
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 20);
    const initialFrame = renderer.screen.captureText();
    const details = renderer.screen.getByRole("region", { name: "approval details" });
    const detailsNodeId = details.nodeId;
    assert.ok(detailsNodeId);
    const detailsPlacement = () => {
      const placement = renderer?.native.applied.geometry?.placements.find(
        (candidate) => candidate.node === detailsNodeId,
      );
      assert.ok(placement, "workspace native geometry must include approval details");
      return placement;
    };
    const initialPlacement = detailsPlacement();
    const initialMaxRow = Math.max(
      0,
      initialPlacement.scrollExtent.height - initialPlacement.contentRect.height,
    );
    for (
      let attempt = 0;
      attempt < 8 && renderer.screen.queryFocused() !== detailsNodeId;
      attempt += 1
    ) {
      await press(renderer, "Tab");
    }
    renderer.screen.assertFocus(detailsNodeId);

    const firstDown = await renderer.user.keyboard("ArrowDown");
    if (!firstDown.ok)
      throw new Error(`${firstDown.error.code}: ${firstDown.error.received.join(", ")}`);
    await renderer.user.idle();
    const firstCommand = firstDown.value.command;
    const firstTargetId = firstCommand?.targetId;
    const firstRoute = {
      commandId: firstCommand?.commandId ?? null,
      key: firstCommand?.key ?? null,
      targetId:
        firstTargetId === null || firstTargetId === undefined ? null : String(firstTargetId),
    };
    const firstPlacement = detailsPlacement();
    const firstFrame = renderer.screen.captureText();
    const initialEvidence = JSON.stringify({
      initialRows: initialFrame.split(/\r?\n/u).slice(0, 20),
      initialBounds: details.node?.bounds,
      initialPlacement: {
        contentRect: initialPlacement.contentRect,
        scrollExtent: initialPlacement.scrollExtent,
        scrollOffset: initialPlacement.scrollOffset,
      },
      initialMaxRow,
      firstRoute,
      firstRows: firstFrame.split(/\r?\n/u).slice(0, 20),
      firstPlacement: {
        contentRect: firstPlacement.contentRect,
        scrollExtent: firstPlacement.scrollExtent,
        scrollOffset: firstPlacement.scrollOffset,
      },
    });
    testContext.diagnostic(initialEvidence);
    assert.ok(
      details.node?.bounds,
      "workspace approval details must have visible cell bounds",
      initialEvidence,
    );
    assert.ok(initialFrame.includes("Review the requested file change"), initialEvidence);
    assert.ok(initialMaxRow > 0, initialEvidence);
    assert.equal(firstRoute.commandId, "approval.scroll", initialEvidence);
    assert.equal(firstRoute.targetId, detailsNodeId, initialEvidence);

    const frames = [initialFrame, firstFrame];
    let placement = firstPlacement;
    let maxRow = Math.max(0, placement.scrollExtent.height - placement.contentRect.height);
    for (let step = 0; step < 64 && placement.scrollOffset.rows < maxRow; step += 1) {
      await press(renderer, "ArrowDown");
      frames.push(renderer.screen.captureText());
      placement = detailsPlacement();
      maxRow = Math.max(0, placement.scrollExtent.height - placement.contentRect.height);
    }
    const bottomEvidence = JSON.stringify({
      maxRow,
      placement: {
        contentRect: placement.contentRect,
        scrollExtent: placement.scrollExtent,
        scrollOffset: placement.scrollOffset,
      },
      bottomRows: frames.at(-1)?.split(/\r?\n/u).slice(0, 20) ?? [],
    });
    testContext.diagnostic(bottomEvidence);
    assert.equal(placement.scrollOffset.rows, maxRow, bottomEvidence);
    assert.ok(frames.join("\n").includes("approved18"), bottomEvidence);

    await press(renderer, "ArrowDown");
    const afterBottomDown = detailsPlacement();
    await press(renderer, "ArrowUp");
    const afterBottomUp = detailsPlacement();
    testContext.diagnostic(
      JSON.stringify({
        route: firstRoute,
        maxRow,
        afterBottomDown: afterBottomDown.scrollOffset,
        afterBottomUp: afterBottomUp.scrollOffset,
      }),
    );
    assert.equal(afterBottomDown.scrollOffset.rows, maxRow);
    assert.equal(
      afterBottomUp.scrollOffset.rows,
      maxRow - 1,
      "full workspace bottom Down then one Up must move immediately",
    );
  } finally {
    renderer?.dispose();
    workspace.dispose();
  }
});

void test("compact approval decisions remain visible with long runtime status", async (testContext) => {
  const approval: PrivateRuntimeApproval = {
    approvalId: "approval-width",
    approvalBinding: "binding-width",
    operation: "edit",
    principal: { kind: "model", provider: "responses", model: "approval-width-model" },
    grantId: "grant-width",
    execution: {
      profileId: "profile-width",
      runId: "run-width",
      generation: "generation-width",
      configRevision: "config-width",
    },
    path: "src/approval-width.txt",
    resourcePath: "/workspace/approval-width/src/approval-width.txt",
    expectedRevision: `sha256:${"0123456789abcdef".repeat(4)}`,
    replacementDigest: `sha256:${"fedcba9876543210".repeat(4)}`,
    replacement: 'export const approvalWidth = "preserved";',
  };
  const snapshotFrame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: {
        runtimeId: "runtime-approval-width",
        historyId: "history-approval-width",
        sessionId: "session-approval-width",
      },
      cursor: "0",
      state: {
        submissions: [],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "active",
      },
      recent: [],
    })}\n`,
  );
  const projection = replayEventProjection(snapshotFrame, []);
  assert.equal(projection.status, "applied");
  if (projection.status !== "applied") throw new Error("initial approval snapshot is invalid");

  const decisionCalls: string[] = [];
  const workspace = createClientWorkspace({
    initialSnapshotFrame: snapshotFrame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: approval.execution.profileId, label: "Approval" },
      projection: projection.projection,
      transcript: [],
    },
    profilePeer: {
      openDraft: () => undefined,
      resolveDraft: () => {
        throw new Error("approval layout does not open profile drafts");
      },
      hasUnsavedChanges: () => false,
      setAppearanceTheme: () => undefined,
      discardDraft: () => false,
      saveDraft: () => {
        throw new Error("approval layout does not save profiles");
      },
      createProfile: () => {
        throw new Error("approval layout does not create profiles");
      },
      saveDraftAsCopy: () => {
        throw new Error("approval layout does not copy profiles");
      },
    },
    requestResync: (reason) => {
      throw new Error(`valid approval notification requested resync: ${reason}`);
    },
    sendFrame: async () => {
      throw new Error("approval layout must not submit a message");
    },
    approvalPeer: {
      decideApproval: async (target, decision) => {
        decisionCalls.push(`${decision}:${target.approvalId}:${target.approvalBinding}`);
      },
      stopSession: async () => undefined,
    },
  });
  const renderer = renderNode(createElement(workspace.Frame), {
    viewport: { columns: 100, rows: 32 },
    actions: workspace.actions,
  });

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    const statusText = "User decision required · model output cannot authorize this file change";
    workspace.receiveNotification(
      encodeRpcNotification("runtime.approval.pending", {
        ...approval,
        operation: "edit" as const,
        principal: {
          kind: "model" as const,
          provider: "responses" as const,
          model: "approval-width-model",
        },
        execution: { ...approval.execution },
      }),
    );
    await renderer.user.idle();
    assert.equal(workspace.getPendingApproval()?.approvalId, approval.approvalId);
    const wideStatusFrame = renderer.screen.captureText();
    visibleWrappedTextRows(wideStatusFrame, statusText);

    const wideApprove = visibleButton(renderer, "Approve this file edit");
    assert.ok(wideApprove.nodeId);
    for (
      let attempts = 0;
      attempts < 16 && renderer.screen.queryFocused() !== wideApprove.nodeId;
      attempts += 1
    ) {
      await press(renderer, "Tab");
    }
    renderer.screen.assertFocus(wideApprove.nodeId);

    const resized = await renderer.user.resize({ columns: 40, rows: 24 });
    assert.ok(resized.ok);
    await renderer.user.idle();
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 24);

    const approve = visibleButton(renderer, "Approve this file edit");
    const deny = visibleButton(renderer, "Deny this file edit");
    assert.ok(approve.nodeId);
    assert.ok(deny.nodeId);
    const frame = renderer.screen.captureText();
    const details = renderer.screen.getByRole("region", { name: "approval details" });
    assert.equal(workspace.getPendingApproval()?.approvalId, approval.approvalId);
    assert.equal(workspace.getPendingApproval()?.approvalBinding, approval.approvalBinding);
    testContext.diagnostic(
      JSON.stringify({
        viewport: { columns: 40, rows: 24 },
        focusedNodeId: renderer.screen.queryFocused(),
        decisions: [
          { name: approve.name, nodeId: approve.nodeId, bounds: approve.node?.bounds },
          { name: deny.name, nodeId: deny.nodeId, bounds: deny.node?.bounds },
        ],
        details: { nodeId: details.nodeId, bounds: details.node?.bounds },
        visibleRows: frame.split(/\r?\n/u).slice(0, 24),
      }),
    );
    const statusRows = visibleWrappedTextRows(frame, statusText);
    renderer.screen.assertFocus(approve.nodeId);
    for (const [name, match] of [
      ["Approve", approve],
      ["Deny", deny],
    ] as const) {
      const bounds = match.node?.bounds;
      assert.ok(bounds, `${name} decision must have applied native cell bounds`);
      assert.ok(bounds.width > 0 && bounds.height > 0);
      assert.ok(bounds.column >= 0 && bounds.row >= 0);
      assert.ok(bounds.column + bounds.width <= 40, `${name} must fit the compact width`);
      assert.ok(bounds.row + bounds.height <= 24, `${name} must fit the compact height`);
    }
    assert.equal(approve.name, "Approve this file edit");
    assert.equal(deny.name, "Deny this file edit");
    assert.ok(frame.includes("Approve file edit"), frame);
    assert.ok(frame.includes("Deny"), frame);
    assert.ok(frame.includes("User decision required"), frame);
    renderer.screen.assertFocus(approve.nodeId);

    assert.ok(details.nodeId);
    for (
      let attempts = 0;
      attempts < 16 && renderer.screen.queryFocused() !== details.nodeId;
      attempts += 1
    ) {
      const shifted = await renderer.user.keyboard({ key: "Tab", modifiers: ["shift"] });
      assert.ok(shifted.ok);
      await renderer.user.idle();
    }
    renderer.screen.assertFocus(details.nodeId);
    const placement = () => {
      const current = renderer.native.applied.geometry?.placements.find(
        (candidate) => candidate.node === details.nodeId,
      );
      assert.ok(current, "approval detail scroll must expose current native geometry");
      return current;
    };
    const compactRows = new Map<number, string>();
    const captureDetailsRows = () => {
      const current = placement();
      const screenRows = renderer.screen.captureText().split(/\r?\n/u);
      for (let row = 0; row < current.contentRect.height; row += 1) {
        const absoluteRow = current.scrollOffset.rows + row;
        const cells =
          screenRows[current.contentRect.row + row]?.slice(
            current.contentRect.column,
            current.contentRect.column + current.contentRect.width,
          ) ?? "";
        const visibleCells = cells.trimEnd();
        const previous = compactRows.get(absoluteRow);
        if (previous !== undefined) assert.equal(previous, visibleCells);
        else compactRows.set(absoluteRow, visibleCells);
      }
    };
    for (let attempts = 0; attempts < 64 && placement().scrollOffset.rows > 0; attempts += 1) {
      await press(renderer, "ArrowUp");
    }
    assert.equal(placement().scrollOffset.rows, 0);
    captureDetailsRows();
    const maxRow = Math.max(0, placement().scrollExtent.height - placement().contentRect.height);
    for (let attempts = 0; attempts < 64 && placement().scrollOffset.rows < maxRow; attempts += 1) {
      await press(renderer, "ArrowDown");
      captureDetailsRows();
    }
    assert.equal(placement().scrollOffset.rows, maxRow);
    const orderedRows = [...compactRows.entries()].toSorted(([left], [right]) => left - right);
    assert.equal(orderedRows.length, placement().scrollExtent.height);
    for (let row = 0; row < placement().scrollExtent.height; row += 1) {
      assert.equal(orderedRows[row]?.[0], row, `native approval row ${row} must be inspectable`);
    }
    const compactDisclosure = orderedRows.map(([, cells]) => cells).join("\n");
    testContext.diagnostic(
      JSON.stringify({
        details: {
          contentRect: placement().contentRect,
          scrollExtent: placement().scrollExtent,
          scrollOffset: placement().scrollOffset,
        },
        collectedContentRows: orderedRows.map(([, cells]) => cells),
      }),
    );
    for (const field of [
      `File: ${approval.resourcePath}`,
      `Workspace path: ${approval.path}`,
      `Profile: ${approval.execution.profileId}`,
      `Run: ${approval.execution.runId}`,
      `Generation: ${approval.execution.generation}`,
      `Current file revision: ${approval.expectedRevision}`,
      `Replacement digest: ${approval.replacementDigest}`,
      approval.replacement,
    ]) {
      visibleWrappedTextRows(compactDisclosure, field);
    }
    assert.deepEqual(decisionCalls, [], "inspection and resize must not decide the pending edit");

    testContext.diagnostic(
      JSON.stringify({
        viewport: { columns: 40, rows: 24 },
        focusedDecision: approve.name,
        statusRows,
        decisions: [
          { name: approve.name, bounds: approve.node?.bounds },
          { name: deny.name, bounds: deny.node?.bounds },
        ],
        detailsAtBottom: {
          contentRect: placement().contentRect,
          scrollExtent: placement().scrollExtent,
          scrollOffset: placement().scrollOffset,
        },
      }),
    );
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.dispose();
  }
});

void test("file approval keeps exact disclosure and decisions in a tiny allocation", async () => {
  const approval: PrivateRuntimeApproval = {
    approvalId: "approval-tiny",
    approvalBinding: "binding-tiny",
    operation: "replace",
    principal: { kind: "model", provider: "responses", model: "tiny-model-with-exact-identity" },
    grantId: "grant-tiny",
    execution: {
      profileId: "profile-tiny-with-retained-identity",
      runId: "run-tiny-with-retained-identity",
      generation: "generation-tiny-with-retained-identity",
      configRevision: "configuration-tiny-with-retained-revision",
    },
    path: "src/tiny-allocation/exact-requested-replacement.txt",
    resourcePath: "/workspace/tiny-allocation/src/exact-requested-replacement.txt",
    expectedRevision: `sha256:${"0123456789abcdef".repeat(4)}`,
    replacementDigest: `sha256:${"fedcba9876543210".repeat(4)}`,
    replacement:
      'export const tinyApproval = "keep every replacement character visible";\n// exact replacement tail',
  };
  const unknownStatus =
    "Decision outcome unknown. User decision required; model output cannot authorize this replacement. Inspect the exact target before proceeding.";
  const pendingStatus =
    "Decision pending for this exact replacement. The outcome remains unknown until the runtime confirms it; do not submit another decision.";
  const decisions: {
    readonly decision: "approve" | "deny";
    readonly target: PrivateRuntimeApproval;
  }[] = [];
  const view = createFileApprovalView(
    { approval, status: unknownStatus, pendingDecision: false },
    {
      approve: (target) => decisions.push({ decision: "approve", target }),
      deny: (target) => decisions.push({ decision: "deny", target }),
    },
  );
  let capturedContext: UIActionContext | undefined;
  let latestApprove: UIActionHandler | undefined;
  let captureOnly = true;
  const observe: ActionObserver = (commandId, handler) => {
    if (baseCommandId(commandId) !== "approval.approve") return handler;
    latestApprove = handler;
    return (context) => {
      capturedContext = context;
      if (!captureOnly) return handler(context);
    };
  };
  const renderer = mountNode(
    jsx(Panel, {
      label: "tiny approval allocation",
      style: {
        layout: {
          width: { kind: "cells", value: 40 },
          height: { kind: "cells", value: 4 },
          padding: 0,
          minWidth: 0,
          minHeight: 0,
        },
      },
      children: jsx(view.source.Component, { viewport: { columns: 40, rows: 6 } }),
    }),
    { viewport: { columns: 120, rows: 40 } },
    observe,
  ).renderer;
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 120);
    assert.equal(renderer.native.applied.rows, 40);
    const parent = renderer.screen.getByRole("region", { name: "tiny approval allocation" });
    const root = renderer.screen.getByRole("application", { name: "SyPi file approval" });
    const details = renderer.screen.getByRole("region", { name: "approval details" });
    const placement = (nodeId: string | null) => {
      const result = renderer.native.applied.geometry?.placements.find(
        (candidate) => candidate.node === nodeId,
      );
      assert.ok(result, "the current applied native geometry must include the control");
      return result;
    };
    assert.deepEqual(placement(parent.nodeId).rect, { column: 0, row: 0, width: 40, height: 4 });
    const nativeRow = (row: number, column: number, width: number) => {
      const frame = renderer.native.applied.nativeFrame;
      assert.ok(frame, "disclosure and decisions require actual native cell paint");
      const spans = frame.spans
        .filter(
          (span) =>
            span.row === row && span.column < column + width && span.column + span.width > column,
        )
        .toSorted((left, right) => left.column - right.column);
      let cells = "";
      let nextColumn = column;
      for (const span of spans) {
        assert.ok(span.column >= nextColumn && span.column + span.width <= column + width);
        for (let offset = 0; offset < span.width; offset += 1) {
          const cell: NativeFrameCell | undefined =
            frame.cells[span.row * frame.columns + span.column + offset];
          assert.ok(cell && cell.kind !== "empty" && cell.spanId === span.id);
        }
        cells += " ".repeat(span.column - nextColumn) + span.text;
        nextColumn = span.column + span.width;
      }
      return cells.trimEnd();
    };
    const assertPinnedDecisions = () => {
      const parentRect = placement(parent.nodeId).contentRect;
      for (const nodeId of [root.nodeId, details.nodeId]) {
        const rect = placement(nodeId).rect;
        assert.ok(rect.width > 0 && rect.height > 0);
        assert.ok(rect.column >= parentRect.column && rect.row >= parentRect.row);
        assert.ok(rect.column + rect.width <= parentRect.column + parentRect.width);
        assert.ok(rect.row + rect.height <= parentRect.row + parentRect.height);
      }
      for (const [name, text] of [
        ["Approve this file replacement", "Approve replacement"],
        ["Deny this file replacement", "Deny replacement"],
      ] as const) {
        const button = visibleButton(renderer, name);
        const current = placement(button.nodeId);
        assert.equal(current.visible, true);
        assert.equal(current.isOverlay, false);
        assert.equal(current.rect.height, 1);
        assert.deepEqual(current.clippedRect, current.rect);
        assert.ok(current.rect.column >= parentRect.column);
        assert.ok(current.rect.column + current.rect.width <= parentRect.column + parentRect.width);
        assert.equal(current.rect.row, parentRect.row + parentRect.height - 1);
        assert.ok(current.rect.width >= text.length);
        const cells = nativeRow(current.rect.row, current.rect.column, current.rect.width);
        assert.ok(cells.includes(text), `${name} must be completely painted in its native bounds`);
      }
    };
    const focus = async (nodeId: string | null) => {
      assert.ok(nodeId);
      for (
        let attempts = 0;
        attempts < 4 && renderer.screen.queryFocused() !== nodeId;
        attempts += 1
      ) {
        await press(renderer, "Tab");
      }
      renderer.screen.assertFocus(nodeId);
    };
    const wheel = async (delta: -1 | 1) => {
      const rect = placement(details.nodeId).contentRect;
      const result = await renderer.user.pointer({
        column: rect.column,
        row: rect.row,
        action: "wheel",
        delta,
      });
      assert.ok(result.ok);
      assert.equal(result.value.command?.commandId, "approval.scroll");
      assert.ok((await renderer.user.idle()).ok);
    };
    const inspectDisclosure = async (
      route: "keyboard" | "pointer",
      target: PrivateRuntimeApproval,
      status: string,
      footer: string,
    ) => {
      await focus(details.nodeId);
      const move = (delta: -1 | 1) =>
        route === "pointer" ? wheel(delta) : press(renderer, delta === 1 ? "ArrowDown" : "ArrowUp");
      for (
        let steps = 0;
        steps < 160 && placement(details.nodeId).scrollOffset.rows > 0;
        steps += 1
      ) {
        await move(-1);
      }
      assert.equal(placement(details.nodeId).scrollOffset.rows, 0);
      const rows = new Map<number, string>();
      const collect = () => {
        assertPinnedDecisions();
        const current = placement(details.nodeId);
        assert.ok(current.contentRect.width > 0 && current.contentRect.height > 0);
        for (let row = 0; row < current.contentRect.height; row += 1) {
          const cells = nativeRow(
            current.contentRect.row + row,
            current.contentRect.column,
            current.contentRect.width,
          );
          const absoluteRow = current.scrollOffset.rows + row;
          const previous = rows.get(absoluteRow);
          if (previous !== undefined) assert.equal(cells, previous);
          rows.set(absoluteRow, cells);
        }
      };
      collect();
      const initial = placement(details.nodeId);
      const maxRow = initial.scrollExtent.height - initial.contentRect.height;
      assert.ok(maxRow > 0 && maxRow < 160);
      for (
        let steps = 0;
        steps < 160 && placement(details.nodeId).scrollOffset.rows < maxRow;
        steps += 1
      ) {
        const previous = placement(details.nodeId).scrollOffset.rows;
        await move(1);
        assert.ok(placement(details.nodeId).scrollOffset.rows > previous);
        collect();
      }
      assert.equal(placement(details.nodeId).scrollOffset.rows, maxRow);
      const ordered = [...rows.entries()].toSorted(([left], [right]) => left - right);
      assert.equal(ordered.length, initial.scrollExtent.height);
      for (let row = 0; row < ordered.length; row += 1) assert.equal(ordered[row]?.[0], row);
      const disclosure = ordered.map(([, cells]) => cells).join("\n");
      for (const field of [
        "file approval · SyPi · a decision is yours",
        "Review the requested file change",
        "Use arrow keys or the mouse wheel to inspect all details.",
        `File: ${target.resourcePath}`,
        `Workspace path: ${target.path}`,
        "Operation: file replacement",
        "Principal: admitted model · responses · tiny-model-with-exact-identity",
        `Profile: ${target.execution.profileId}`,
        `Run: ${target.execution.runId}`,
        `Generation: ${target.execution.generation}`,
        `Configuration revision: ${target.execution.configRevision}`,
        `Current file revision: ${target.expectedRevision}`,
        `Replacement digest: ${target.replacementDigest}`,
        "Requested replacement",
        ...target.replacement.split("\n"),
        status,
        footer,
      ])
        visibleWrappedTextRows(disclosure, field);
    };
    await inspectDisclosure("keyboard", approval, unknownStatus, "awaiting you");
    assert.deepEqual(decisions, []);
    assertAction(
      await renderer.user.clickTarget(visibleButton(renderer, "Approve this file replacement")),
      "approval.approve",
    );
    assert.ok(capturedContext);
    const staleContext = capturedContext;
    const staleApprove = latestApprove;
    assert.ok(staleApprove);
    const revised: PrivateRuntimeApproval = {
      ...approval,
      replacement: `${approval.replacement}\n// revised exact disclosure`,
      replacementDigest: `sha256:${"abcdef0123456789".repeat(4)}`,
    };
    view.update({ approval: revised, status: unknownStatus, pendingDecision: false });
    assert.ok((await renderer.user.idle()).ok);
    await dispatchRefused(
      () => staleApprove(staleContext),
      () => decisions,
    );
    assert.deepEqual(decisions, [], "a replaced disclosure must reject its old native context");
    captureOnly = false;
    assertAction(
      await renderer.user.clickTarget(visibleButton(renderer, "Approve this file replacement")),
      "approval.approve",
    );
    assert.deepEqual(decisions, [{ decision: "approve", target: revised }]);
    view.update({ approval: revised, status: pendingStatus, pendingDecision: true });
    assert.ok((await renderer.user.idle()).ok);
    await inspectDisclosure("pointer", revised, pendingStatus, "decision pending");
    for (const name of ["Approve this file replacement", "Deny this file replacement"]) {
      const button = visibleButton(renderer, name);
      assert.equal(button.node?.state.disabled, true);
      const result = await renderer.user.clickTarget(button);
      assert.ok(result.ok);
      assert.equal(result.value.command, null);
    }
    const pendingContext = capturedContext;
    assert.ok(pendingContext);
    const pendingApprove = latestApprove;
    assert.ok(pendingApprove);
    await dispatchRefused(
      () => pendingApprove(pendingContext),
      () => decisions,
    );
    assert.deepEqual(decisions, [{ decision: "approve", target: revised }]);
    view.update({ approval: revised, status: unknownStatus, pendingDecision: false });
    assert.ok((await renderer.user.idle()).ok);
    const deny = visibleButton(renderer, "Deny this file replacement");
    await focus(deny.nodeId);
    assert.equal(baseCommandId((await press(renderer, "Enter")).commandId), "approval.deny");
    assert.deepEqual(decisions, [
      { decision: "approve", target: revised },
      { decision: "deny", target: revised },
    ]);
    assertPinnedDecisions();
  } finally {
    assert.equal(renderer.dispose().ok, true);
    view.dispose();
  }
});

void test("file approval decisions reject replaced request contexts", async () => {
  const approvalA: PrivateRuntimeApproval = {
    approvalId: "approval-a",
    approvalBinding: "binding-a",
    operation: "edit",
    principal: { kind: "model", provider: "responses", model: "approval-context-model" },
    grantId: "grant-a",
    execution: {
      profileId: "profile-a",
      runId: "run-a",
      generation: "generation-a",
      configRevision: "config-a",
    },
    path: "note-a.txt",
    resourcePath: "/workspace/note-a.txt",
    expectedRevision: "revision-a",
    replacementDigest: "digest-a",
    replacement: "A",
  };
  const approvalB: PrivateRuntimeApproval = {
    ...approvalA,
    approvalId: "approval-b",
    approvalBinding: "binding-b",
    grantId: "grant-b",
    execution: {
      profileId: "profile-a",
      runId: "run-b",
      generation: "generation-b",
      configRevision: "config-b",
    },
    path: "note-b.txt",
    resourcePath: "/workspace/note-b.txt",
    expectedRevision: "revision-b",
    replacementDigest: "digest-b",
    replacement: "B",
  };
  const snapshotFrame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: {
        runtimeId: "runtime-approval-context",
        historyId: "history-approval-context",
        sessionId: "session-approval-context",
      },
      cursor: "0",
      state: {
        submissions: [],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "active",
      },
      recent: [],
    })}\n`,
  );
  const projection = replayEventProjection(snapshotFrame, []);
  assert.equal(projection.status, "applied");
  if (projection.status !== "applied") throw new Error("approval context snapshot is invalid");
  const initialSnapshot = {
    connection: "connected" as const,
    profile: { id: approvalA.execution.profileId, label: "Approval" },
    projection: projection.projection,
    transcript: [],
  };

  const peerDecisions: {
    readonly decision: "deny" | "allow-once" | "always-workspace" | "always-all";
    readonly approvalId: string;
    readonly approvalBinding: string;
    readonly execution: PrivateRuntimeApproval["execution"];
  }[] = [];
  const peerTargets: PrivateRuntimeApproval[] = [];
  const pendingDecisions: {
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
  }[] = [];
  const resyncReasons: string[] = [];
  const workspace = createClientWorkspace({
    initialSnapshotFrame: snapshotFrame,
    initialSnapshot,
    profilePeer: {
      openDraft: () => undefined,
      resolveDraft: () => {
        throw new Error("approval context workspace does not open profile drafts");
      },
      hasUnsavedChanges: () => false,
      setAppearanceTheme: () => undefined,
      discardDraft: () => false,
      saveDraft: () => {
        throw new Error("approval context workspace does not save profiles");
      },
      createProfile: () => {
        throw new Error("approval context workspace does not create profiles");
      },
      saveDraftAsCopy: () => {
        throw new Error("approval context workspace does not copy profiles");
      },
    },
    requestResync: (reason) => resyncReasons.push(reason),
    sendFrame: async () => undefined,
    initialApproval: approvalA,
    approvalPeer: {
      decideApproval: async (target, decision) => {
        peerTargets.push(target);
        peerDecisions.push({
          decision,
          approvalId: target.approvalId,
          approvalBinding: target.approvalBinding,
          execution: { ...target.execution },
        });
        await new Promise<void>((resolve, reject) => {
          pendingDecisions.push({ resolve, reject });
        });
      },
      stopSession: async () => undefined,
    },
  });

  let captureStaleContext = true;
  const nativeContexts: {
    stale: UIActionContext | null;
    pointer: UIActionContext | null;
    keyboard: UIActionContext | null;
  } = { stale: null, pointer: null, keyboard: null };
  let staleApprove: UIActionHandler | undefined;
  let latestDeny: UIActionHandler | undefined;
  const observe: ActionObserver = (commandId, handler) => {
    if (baseCommandId(commandId) === "approval.approve")
      return (context) => {
        if (captureStaleContext) {
          captureStaleContext = false;
          nativeContexts.stale = context;
          staleApprove = handler;
          return;
        }
        if (context.inputRoute === "pointer") nativeContexts.pointer = context;
        return handler(context);
      };
    if (baseCommandId(commandId) === "approval.deny")
      return (context) => {
        latestDeny = handler;
        if (context.inputRoute === "keyboard") nativeContexts.keyboard = context;
        return handler(context);
      };
    return handler;
  };
  const { renderer, registry } = mountNode(
    createElement(workspace.Frame),
    { viewport: { columns: 100, rows: 32 }, actions: workspace.actions },
    observe,
  );
  function retainedDeny(): UIActionHandler {
    assert.ok(latestDeny);
    return latestDeny;
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    const capturedA = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this file edit"),
    );
    assertAction(capturedA, "approval.approve");
    await renderer.user.idle();
    const staleContext = nativeContexts.stale;
    assert.ok(staleContext);
    assert.equal(staleContext.inputRoute, "pointer");
    assert.deepEqual(peerDecisions, []);

    workspace.updateSnapshot(initialSnapshot, snapshotFrame, approvalB, undefined);
    await renderer.user.idle();
    assert.deepEqual(workspace.getPendingApproval(), approvalA);
    assert.deepEqual(resyncReasons, ["pending-file-approval-owner-conflict"]);
    const settleA = await renderer.user.clickTarget(visibleButton(renderer, "Deny this file edit"));
    assertAction(settleA, "approval.deny");
    await renderer.user.idle();
    const decisionA = pendingDecisions.shift();
    assert.ok(decisionA);
    assert.deepEqual(peerTargets.splice(0), [approvalA]);
    assert.deepEqual(peerDecisions.splice(0), [
      {
        decision: "deny",
        approvalId: approvalA.approvalId,
        approvalBinding: approvalA.approvalBinding,
        execution: approvalA.execution,
      },
    ]);
    decisionA.resolve();
    await renderer.user.idle();
    assert.equal(workspace.getPendingApproval(), null);
    assert.deepEqual(resyncReasons.splice(0), [
      "pending-file-approval-owner-conflict",
      "runtime-pending-approval-refresh",
    ]);
    workspace.updateSnapshot(initialSnapshot, snapshotFrame, approvalB, undefined);
    await renderer.user.idle();
    assert.deepEqual(workspace.getPendingApproval(), approvalB);
    const staleHandler = staleApprove;
    assert.ok(staleHandler);
    await dispatchRefused(
      () => staleHandler(staleContext),
      () => peerDecisions.length,
    );
    // A program, not a person, cannot decide even at the current owner.
    await mountedAction(
      registry,
      "approval.approve",
    )({ ...staleContext, inputRoute: "programmatic" });
    assert.deepEqual(peerDecisions, []);

    const freshPointer = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this file edit"),
    );
    assertAction(freshPointer, "approval.approve");
    await renderer.user.idle();
    const pointerContext = nativeContexts.pointer;
    assert.ok(pointerContext);
    assert.equal(pointerContext.inputRoute, "pointer");
    assert.deepEqual(peerDecisions, [
      {
        decision: "allow-once",
        approvalId: approvalB.approvalId,
        approvalBinding: approvalB.approvalBinding,
        execution: approvalB.execution,
      },
    ]);
    const pendingDeny = visibleButton(renderer, "Deny this file edit");
    assert.equal(pendingDeny.node?.state.disabled, true);
    const pendingClick = await renderer.user.clickTarget(pendingDeny);
    assert.ok(pendingClick.ok);
    assert.equal(pendingClick.value.command, null);
    assert.equal(peerDecisions.length, 1);

    workspace.updateSnapshot(initialSnapshot, snapshotFrame, approvalB, undefined);
    await renderer.user.idle();
    const denyButton = visibleButton(renderer, "Deny this file edit");
    assert.ok(denyButton.nodeId);
    for (
      let attempts = 0;
      attempts < 16 && renderer.screen.queryFocused() !== denyButton.nodeId;
      attempts += 1
    ) {
      await press(renderer, "Tab");
    }
    renderer.screen.assertFocus(denyButton.nodeId);
    const freshKeyboard = await press(renderer, "Enter");
    assert.equal(baseCommandId(freshKeyboard.commandId), "approval.deny");
    await renderer.user.idle();
    const keyboardContext = nativeContexts.keyboard;
    assert.ok(keyboardContext);
    assert.equal(keyboardContext.inputRoute, "keyboard");
    assert.deepEqual(peerDecisions, [
      {
        decision: "allow-once",
        approvalId: approvalB.approvalId,
        approvalBinding: approvalB.approvalBinding,
        execution: approvalB.execution,
      },
      {
        decision: "deny",
        approvalId: approvalB.approvalId,
        approvalBinding: approvalB.approvalBinding,
        execution: approvalB.execution,
      },
    ]);

    const changedB: PrivateRuntimeApproval = {
      ...approvalB,
      replacement: "B revised",
      replacementDigest: "digest-b-revised",
    };
    workspace.updateSnapshot(initialSnapshot, snapshotFrame, changedB, undefined);
    await renderer.user.idle();
    const earlierApproval = pendingDecisions[0];
    const earlierDenial = pendingDecisions[1];
    assert.ok(earlierApproval);
    assert.ok(earlierDenial);
    earlierApproval.resolve();
    earlierDenial.reject(new Error("old decision connection lost"));
    await renderer.user.idle();
    assert.deepEqual(workspace.getPendingApproval(), changedB);
    assert.equal(visibleButton(renderer, "Approve this file edit").node?.state.disabled, false);
    assert.deepEqual(resyncReasons, []);

    const changedClick = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this file edit"),
    );
    assertAction(changedClick, "approval.approve");
    await renderer.user.idle();
    const unknownDecision = pendingDecisions[2];
    assert.ok(unknownDecision);
    unknownDecision.reject(new Error("decision connection lost"));
    await renderer.user.idle();
    assert.deepEqual(workspace.getPendingApproval(), changedB);
    assert.deepEqual(resyncReasons, ["file-approval-decision-outcome-unknown"]);
    assert.equal(visibleButton(renderer, "Approve this file edit").node?.state.disabled, true);
    assert.equal(visibleButton(renderer, "Deny this file edit").node?.state.disabled, true);
    workspace.receiveNotification(
      encodeRpcNotification("runtime.approval.pending", {
        ...changedB,
        principal: changedB.principal ? { ...changedB.principal } : undefined,
        execution: { ...changedB.execution },
      }),
    );
    await renderer.user.idle();
    assert.deepEqual(workspace.getPendingApproval(), changedB);
    assert.equal(visibleButton(renderer, "Approve this file edit").node?.state.disabled, true);
    assert.equal(visibleButton(renderer, "Deny this file edit").node?.state.disabled, true);
    assert.deepEqual(resyncReasons, ["file-approval-decision-outcome-unknown"]);
    const unknownClick = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this file edit"),
    );
    assert.ok(unknownClick.ok);
    assert.equal(unknownClick.value.command, null);
    await dispatchRefused(
      () => retainedDeny()(keyboardContext),
      () => peerDecisions.length,
    );
    assert.equal(peerDecisions.length, 3);

    workspace.updateSnapshot(initialSnapshot, snapshotFrame, changedB, undefined);
    await renderer.user.idle();
    const reconciledClick = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this file edit"),
    );
    assertAction(reconciledClick, "approval.approve");
    await renderer.user.idle();
    assert.equal(peerDecisions.length, 4);
    assert.deepEqual(peerTargets, [approvalB, approvalB, changedB, changedB]);
    const reconciledDecision = pendingDecisions[3];
    assert.ok(reconciledDecision);
    reconciledDecision.resolve();
    await renderer.user.idle();
    assert.equal(workspace.getPendingApproval(), null);

    workspace.dispose();
    await dispatchRefused(
      () => retainedDeny()(keyboardContext),
      () => peerDecisions.length,
    );
    assert.equal(peerDecisions.length, 4);
    assert.deepEqual(resyncReasons, ["file-approval-decision-outcome-unknown"]);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.dispose();
  }
});

void test("four file choices disclose exact scope and stale narrow view cannot approve replacement", async () => {
  const state = {
    approval: {
      approvalId: "four-file",
      approvalBinding: "binding",
      operation: "read" as const,
      grantId: "grant",
      execution: { profileId: "original", runId: "run", generation: "g", configRevision: "c" },
      path: "src/note",
      resourcePath: "/workspace/src/note",
      expectedRevision: "r",
      replacementDigest: "",
      replacement: "",
    },
    status: "",
    pendingDecision: false,
  };
  const selector = {
    family: "file" as const,
    operations: ["read" as const],
    resource: { kind: "exact" as const, path: "src/note" },
  };
  const decisions: unknown[] = [];
  const view = createFileApprovalView(state, {
    approve: () => assert.fail("old control"),
    deny: () => assert.fail("old control"),
    consent: {
      load: async (target) => ({
        approvalId: target.approvalId,
        profileId: "original",
        workspaceId: "workspace",
        incarnation: "i",
        epoch: 0,
        revision: "risk1",
        defaultOfferId: "local",
        persistentUnavailableReason: null,
        offers: [
          {
            id: "local",
            selector,
            scope: { kind: "workspace", workspaceId: "workspace" },
            highRisk: false,
            risk: "Reads disclose workspace data",
          },
          {
            id: "all",
            selector,
            scope: { kind: "all-workspaces" },
            highRisk: true,
            risk: "Reads across projects",
          },
        ],
      }),
      decide: async (...args) => {
        decisions.push(args);
      },
      invalidate: () => view.update(state),
    },
  });
  let retainedContext: UIActionContext | undefined;
  let retainedActivate: UIActionHandler | undefined;
  let hold = true;
  const renderer = mountView(
    view.source,
    { viewport: { columns: 32, rows: 8 } },
    (commandId, handler) =>
      !commandId.startsWith("consent.file:")
        ? handler
        : async (context) => {
            if (hold) {
              retainedContext = context;
              retainedActivate = handler;
            } else await handler(context);
          },
  ).renderer;
  try {
    await renderer.user.idle();
    for (const name of [
      "Deny",
      "Allow Once — this operation only",
      "Always allow for this Workspace — workspace",
      "Always Allow — this profile in all workspaces",
    ])
      assert.ok(renderer.screen.getByRole("button", { name }));
    const retained = renderer.screen.getByRole("button", {
      name: "Allow Once — this operation only",
    });
    const heldClick = await renderer.user.clickTarget(retained);
    assert.ok(heldClick.ok);
    assert.equal(heldClick.value.pointer?.activated, true);
    assert.ok(retainedContext);
    assert.match(retainedContext.commandId, /^consent\.file:/u);
    hold = false;
    state.approval = {
      ...state.approval,
      approvalId: "replacement",
      approvalBinding: "new-binding",
    };
    view.update(state);
    await renderer.user.idle();
    const lateContext = retainedContext;
    const lateActivate = retainedActivate;
    assert.ok(lateContext && lateActivate);
    await dispatchRefused(
      () => lateActivate(lateContext),
      () => decisions,
    );
    assert.deepEqual(decisions, []);
    assert.ok(
      renderer.screen.getByRole("button", {
        name: "Always Allow — this profile in all workspaces",
      }),
    );
    const currentClick = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Allow Once — this operation only" }),
    );
    assert.ok(currentClick.ok);
    assert.equal(currentClick.value.pointer?.activated, true);
    assert.equal(decisions.length, 1, "current replacement control remains usable");
  } finally {
    renderer.dispose();
    view.dispose();
  }
});

const offers = (approvalId: string, selector: GrantSelector) => ({
  approvalId,
  profileId: "original",
  workspaceId: "workspace",
  incarnation: "i",
  epoch: 0,
  revision: "risk1",
  defaultOfferId: "local",
  persistentUnavailableReason: null,
  offers: [
    {
      id: "local",
      selector,
      scope: { kind: "workspace" as const, workspaceId: "workspace" },
      highRisk: false,
      risk: "Scoped risk",
    },
  ],
});
void test("a file approval's consent handler cannot decide an MCP approval after the surface swaps", async () => {
  const fileState = {
    approval: {
      approvalId: "file-approval",
      approvalBinding: "binding",
      operation: "read" as const,
      grantId: "grant",
      execution: { profileId: "original", runId: "run", generation: "g", configRevision: "c" },
      path: "src/note",
      resourcePath: "/workspace/src/note",
      expectedRevision: "r",
      replacementDigest: "",
      replacement: "",
    },
    status: "",
    pendingDecision: false,
  };
  const fileDecisions: unknown[] = [];
  const mcpDecisions: unknown[] = [];
  const fileView = createFileApprovalView(fileState, {
    approve: () => assert.fail("not approved"),
    deny: () => assert.fail("not denied"),
    consent: {
      load: async (target) =>
        offers(target.approvalId, {
          family: "file",
          operations: ["read"],
          resource: { kind: "exact", path: "src/note" },
        }),
      decide: async (...args) => {
        fileDecisions.push(args);
      },
      invalidate: () => fileView.update(fileState),
    },
  });
  const mcpSelector = {
    family: "mcp" as const,
    serverIdentity: "server",
    tool: "tool",
    schemaBinding: "schema",
    argumentsDigest: "digest",
  };
  const mcpApproval = {
    approvalId: "mcp-approval",
    binding: "binding",
    execution: { profileId: "original", runId: "run", generation: "g", configRevision: "c" },
    tool: "tool",
    arguments: {},
    selector: mcpSelector,
  } as McpApproval;
  const mcpView = createMcpApprovalView(
    {
      getMcpApprovalOffers: async (target) => offers(target.approvalId, mcpSelector),
      decideMcpApproval: async (...args) => {
        mcpDecisions.push(args);
      },
    },
    () => {},
  );
  mcpView.update(mcpApproval);
  let surface!: (next: "file" | "mcp") => void;
  function Surface() {
    const [shown, setShown] = useState<"file" | "mcp">("file");
    surface = setShown;
    const View = shown === "file" ? fileView.source.Component : mcpView.source.Component;
    return createElement(View, {});
  }
  let retainedContext: UIActionContext | undefined;
  const { renderer, registry } = mountNode(
    createElement(Surface),
    { viewport: { columns: 60, rows: 24 } },
    (commandId, handler) =>
      !commandId.startsWith("consent.file:")
        ? handler
        : (context) => {
            retainedContext = context;
            return handler(context);
          },
  );
  try {
    await renderer.user.idle();
    const consentClick = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Allow Once — this operation only" }),
    );
    assert.ok(consentClick.ok);
    assert.equal(fileDecisions.length, 1);
    const fileId = retainedContext?.commandId;
    assert.match(fileId ?? "", /^consent\.file:/u);

    surface("mcp");
    await renderer.user.idle();
    assert.ok(fileId && registry.getHandler(fileId) === undefined, "the swap releases the id");
    const mcpIds = liveCommandIds(registry).filter((id) => id.startsWith("consent."));
    assert.ok(mcpIds.length > 0);
    for (const id of mcpIds) assert.match(id, /^consent\.mcp:/u);
    assert.ok(retainedContext);
    const stale = retainedContext;
    await assert.rejects(
      async () => {
        const handler = registry.getHandler(stale.commandId);
        if (!handler) throw Object.assign(new Error("refused"), { code: "react-adapter-disposed" });
        await handler(stale);
      },
      { code: "react-adapter-disposed" },
    );
    assert.deepEqual(mcpDecisions, [], "the file press must not decide the MCP approval");
    assert.equal(fileDecisions.length, 1);
  } finally {
    renderer.dispose();
    fileView.dispose();
    mcpView.dispose();
  }
});

for (const operation of ["read", "edit"] as const) {
  void test(`${operation} file approval discloses only what the operation changes`, async () => {
    const view = createFileApprovalView(
      {
        approval: {
          approvalId: `${operation}-disclosure`,
          approvalBinding: "binding",
          operation,
          grantId: "grant",
          execution: { profileId: "profile", runId: "run", generation: "g", configRevision: "c" },
          path: "allowed/notes.txt",
          resourcePath: "/workspace/allowed/notes.txt",
          expectedRevision: "r",
          replacementDigest: operation === "read" ? "" : "sha256:replacement",
          replacement: operation === "read" ? "" : "new notes",
        },
        status: "",
        pendingDecision: false,
      },
      { approve: () => assert.fail("not approved"), deny: () => assert.fail("not denied") },
    );
    const renderer = renderView(view.source, { viewport: { columns: 100, rows: 40 } });
    try {
      await renderer.user.idle();
      const text = renderer.screen.captureText();
      if (operation === "read") {
        assert.match(text, /Review the requested file read/u);
        assert.doesNotMatch(text, /file change|Requested replacement|Replacement digest/u);
      } else {
        assert.match(text, /Review the requested file change/u);
        assert.match(text, /Replacement digest: sha256:replacement/u);
        assert.match(text, /Requested replacement/u);
        assert.match(text, /new notes/u);
      }
    } finally {
      assert.equal(renderer.dispose().ok, true);
      view.dispose();
    }
  });
}
