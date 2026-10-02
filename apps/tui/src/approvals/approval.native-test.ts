import assert from "node:assert/strict";
import test from "node:test";

import { testRender } from "@sytui/testing";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application.ts";
import { createFileApprovalView } from "./approval.tsx";

type TestRenderer = ReturnType<typeof testRender>;
type ClickResult = Awaited<ReturnType<TestRenderer["user"]["clickTarget"]>>;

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
  const renderer = testRender(view.source, {
    viewport: { columns: 100, rows: 28 },
    actions: view.actions,
  });

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 100);
    assert.equal(renderer.native.applied.rows, 28);

    const details = renderer.screen.getByRole("region", { name: "approval details" });
    assert.ok(details.nodeId);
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
    const compactFrames = [renderer.screen.captureText()];
    for (let step = 0; step < 64 && !compactFrames.at(-1)?.includes("approved18"); step += 1) {
      await press(renderer, "ArrowDown");
      compactFrames.push(renderer.screen.captureText());
    }
    const compactDisclosure = compactFrames.join("\n");
    assert.ok(compactDisclosure.includes("pending-note.md"));
    assert.ok(compactDisclosure.includes("profile-approval"));
    assert.ok(compactDisclosure.includes("generation-2"));
    const compactFirstLineFrame = compactFrames.find((frame) => frame.includes("approved01")) ?? "";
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
      const frame = compactFrames.find((candidate) => candidate.includes(marker)) ?? "";
      const rows = frame.split(/\r?\n/u);
      const markerRow = rows.findIndex((row) => row.includes(marker));
      const visibleRows =
        markerRow < 0 ? rows.slice(0, 4) : rows.slice(Math.max(0, markerRow - 1), markerRow + 3);
      assert.ok(
        compactDisclosure.includes(line),
        JSON.stringify({ expectedReplacementLine: line, visibleRows }),
      );
    }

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
    const detailsNodeId = renderer.screen.getByRole("region", { name: "approval details" }).nodeId;
    const detailsPlacement = renderer.native.applied.geometry?.placements.find(
      (placement) => placement.node === detailsNodeId,
    );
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
      appliedScroll: detailsPlacement
        ? {
            node: detailsPlacement.node,
            offset: detailsPlacement.scrollOffset,
            extent: detailsPlacement.scrollExtent,
            content: detailsPlacement.contentRect,
          }
        : null,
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
