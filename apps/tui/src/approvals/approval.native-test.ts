import assert from "node:assert/strict";
import test from "node:test";

import { testRender } from "@sytui/testing";
import type { AppSource, SytuiMeasuredScroll, UIActionContext } from "sytui";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application.ts";
import { createClientWorkspace } from "../app/client-app.tsx";
import { createFileApprovalView } from "./approval.tsx";

type TestRenderer = ReturnType<typeof testRender>;
type ClickResult = Awaited<ReturnType<TestRenderer["user"]["clickTarget"]>>;

function summarizeMeasurement(measurement: SytuiMeasuredScroll | null | undefined) {
  if (!measurement) return null;
  const { target, commit } = measurement;
  const placement = commit.geometry?.placements.find(
    (candidate) =>
      candidate.node === target.node &&
      candidate.generation === target.generation &&
      candidate.nativeNode === target.nativeNode,
  );
  return {
    target,
    commitViewport: { columns: commit.columns, rows: commit.rows },
    placement: placement
      ? {
          node: placement.node,
          generation: placement.generation,
          nativeNode: placement.nativeNode,
          contentRect: placement.contentRect,
          scrollExtent: placement.scrollExtent,
          scrollOffset: placement.scrollOffset,
        }
      : null,
  };
}

function assertAction(result: ClickResult, commandId: string): void {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.received.join(", ")}`);
  assert.equal(result.value.route, "pointer");
  assert.equal(result.value.command?.commandId, commandId);
  assert.equal(result.value.pointer?.activated, true);
}

function visibleButton(renderer: TestRenderer, name: string) {
  const match = renderer.screen.getByRole("button", { name });
  assert.ok(match.node?.bounds, `${name} must have visible cell bounds`);
  assert.ok(match.node.bounds.width > 0 && match.node.bounds.height > 0);
  return match;
}

async function press(
  renderer: TestRenderer,
  key: string,
): Promise<{ readonly commandId: string | null; readonly key: string | null }> {
  const result = await renderer.user.keyboard(key);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.received.join(", ")}`);
  await renderer.user.idle();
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
  let lastScrollActionNodeId: string | null = null;
  let probePhase: string | null = null;
  const measuredSamples: unknown[] = [];
  const scrollAction = view.actions["approval.scroll"];
  const actions = {
    ...view.actions,
    "approval.scroll": (context: UIActionContext) => {
      lastScrollActionNodeId = context.nodeId;
      return scrollAction(context);
    },
  };
  const source: AppSource<number> = {
    getSnapshot: () => view.source.getSnapshot(),
    subscribe: (listener) => view.source.subscribe(listener),
    render: (revision, context) => {
      if (probePhase !== null && lastScrollActionNodeId !== null) {
        const phase = probePhase;
        probePhase = null;
        const actionMeasurement = context?.measuredScrollFor?.(lastScrollActionNodeId);
        const detailsMeasurement =
          detailsNodeId === null ? undefined : context?.measuredScrollFor?.(detailsNodeId);
        measuredSamples.push({
          phase,
          actionNodeId: lastScrollActionNodeId,
          detailsNodeId,
          lookupAvailable: context?.measuredScrollFor !== undefined,
          byActionNode: summarizeMeasurement(actionMeasurement),
          byDetailsNode: summarizeMeasurement(detailsMeasurement),
        });
      }
      return view.source.render(revision, context);
    },
    dispose: () => view.source.dispose(),
  };
  const renderer = testRender(source, {
    viewport: { columns: 100, rows: 28 },
    actions,
  });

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
      await renderer.user.idle();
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
    assert.ok(wideDisclosure.includes(approval.expectedRevision));
    assert.ok(wideDisclosure.includes(approval.replacementDigest));
    for (const line of replacementLines) assert.ok(wideDisclosure.includes(line));

    visibleButton(renderer, "Approve this file edit");
    visibleButton(renderer, "Deny this file edit");

    const resized = await renderer.user.resize({ columns: 40, rows: 20 });
    assert.ok(resized.ok);
    await renderer.user.idle();
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 20);
    renderer.screen.assertFocus(details.nodeId);
    visibleButton(renderer, "Approve this file edit");
    visibleButton(renderer, "Deny this file edit");

    for (let step = 0; step < 64; step += 1) await press(renderer, "ArrowUp");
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
      `Profile: ${approval.execution.profileId}`,
      `Run: ${approval.execution.runId}`,
      `Generation: ${approval.execution.generation}`,
      `Current file revision: ${approval.expectedRevision}`,
      `Replacement digest: ${approval.replacementDigest}`,
    ]) {
      const prefix = field.slice(0, Math.min(12, field.length));
      const startRow = compactTextRows.findIndex((row) => row.includes(prefix));
      assert.ok(startRow >= 0, `compact native cells must show ${prefix}`);
      const startColumn = compactTextRows[startRow]?.indexOf(prefix) ?? -1;
      assert.ok(startColumn >= 0);
      let visibleField = compactTextRows[startRow]?.slice(startColumn) ?? "";
      for (
        let row = startRow + 1;
        row < compactTextRows.length && visibleField.length < field.length;
        row += 1
      ) {
        visibleField += compactTextRows[row];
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
    probePhase = "bottom down";
    await press(renderer, "ArrowDown");
    const afterBottomDown = detailsPlacement();
    assert.equal(detailsPlacement().scrollOffset.rows, compactBottom.scrollOffset.rows);
    probePhase = "bottom up";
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
        measuredSamples,
      }),
    );
    assert.equal(
      detailsPlacement().scrollOffset.rows,
      compactBottom.scrollOffset.rows - 1,
      "one Up after a bottom overscroll attempt must move immediately",
    );

    for (let step = 0; step < 64; step += 1) await press(renderer, "ArrowUp");
    let horizontalRoute: Awaited<ReturnType<typeof press>> = {
      commandId: null,
      key: null,
    };
    for (let step = 0; step < 80; step += 1) {
      horizontalRoute = await press(renderer, "ArrowRight");
    }
    const horizontalFrames = [renderer.screen.captureText()];
    for (let step = 0; step < 64; step += 1) {
      await press(renderer, "ArrowDown");
      horizontalFrames.push(renderer.screen.captureText());
    }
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
      visibleButton(renderer, "Approve this file edit"),
    );
    assertAction(approveResult, "approval.approve");
    assert.deepEqual(decisions, ["approve:approval-current"]);

    view.update({ approval, status: "Decision pending", pendingDecision: true });
    await renderer.user.idle();
    for (const name of ["Approve this file edit", "Deny this file edit"]) {
      const button = visibleButton(renderer, name);
      assert.equal(button.node?.state.disabled, true);
    }
    await renderer.user.clickTarget(visibleButton(renderer, "Deny this file edit"));
    assert.deepEqual(decisions, ["approve:approval-current"]);

    const wide = await renderer.user.resize({ columns: 100, rows: 28 });
    assert.ok(wide.ok);
    await renderer.user.idle();
    assert.equal(renderer.native.applied.columns, 100);
    assert.equal(renderer.native.applied.rows, 28);
    for (const name of ["Approve this file edit", "Deny this file edit"]) {
      const button = visibleButton(renderer, name);
      assert.equal(button.node?.state.disabled, true);
    }

    currentApproval = nextApproval;
    view.update({ approval: nextApproval, status: "", pendingDecision: false });
    await renderer.user.idle();
    const nextFrame = renderer.screen.captureText();
    assert.ok(nextFrame.includes("profile-next"), nextFrame);
    assert.ok(nextFrame.includes("run-next"), nextFrame);
    assert.ok(nextFrame.includes("another-note.txt"), nextFrame);
    assert.ok(!nextFrame.includes("pending-note.md"), nextFrame);
    const deny = visibleButton(renderer, "Deny this file edit");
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
    renderer = testRender(workspace.source, {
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
    workspace.source.dispose();
  }
});
