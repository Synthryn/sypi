import assert from "node:assert/strict";
import test from "node:test";

import type { testRender } from "@sytui/testing";
import { renderNode, renderView as renderReactView } from "../../../../tests/helpers/react-view.ts";
import { Stack } from "@sytui/react";
import { jsx } from "@sytui/react/jsx-runtime";
import type { UIActionContext } from "sytui";
import type { CommandUserApprovalRequest } from "../../../../packages/runtime/src/commands/command-approval.ts";
import type { DisplayedGrantChoice } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { GrantDecision } from "../../../../packages/runtime/src/service/grants.ts";
import {
  createCommandApprovalView,
  type CommandApprovalDecisionTarget,
  type CommandApprovalViewState,
} from "./command-approval.tsx";

type TestRenderer = ReturnType<typeof testRender>;
type ClickResult = Awaited<ReturnType<TestRenderer["user"]["clickTarget"]>>;
type CommandApprovalView = ReturnType<typeof createCommandApprovalView>;
/**
 * The view as a React component inside a fixed-size parent, which also tells it the size it was
 * allocated: a view lays itself out for the viewport it is given, so a parent smaller than the
 * host's must say so rather than clip a tree already resolved for the host.
 */
function allocatedParent(
  view: CommandApprovalView,
  allocated: { readonly columns: number; readonly rows: number },
) {
  return jsx(Stack, {
      direction: "column",
      style: {
        layout: {
          width: { kind: "cells", value: allocated.columns },
          height: { kind: "cells", value: allocated.rows },
          minWidth: 0,
          minHeight: 0,
          overflow: "hidden",
        },
      },
      children: jsx(view.source.Component, { viewport: allocated }),
    });
}

type Decision = {
  readonly decision: "approve" | "deny";
  readonly target: CommandApprovalDecisionTarget;
};

function approval(id: string, tail: string): CommandApprovalViewState["approval"] {
  const argsTail = `--output=${"piece-".repeat(90)}${tail}`;
  const request: CommandUserApprovalRequest = {
    callId: `call-${id}`,
    execution: {
      profileId: `profile-${id}`,
      runId: `run-${id}`,
      generation: `generation-${id}`,
      configRevision: `config-${id}`,
    },
    mode: "always-ask",
    reason: "always-ask",
    action: {
      executable: "/usr/bin/env",
      argv: ["--token", "[redacted]", argsTail],
      cwd: `/workspace/${"command-review-".repeat(12)}${id}`,
      environment: [{ key: "API_TOKEN", value: "[redacted]" }],
      redacted: true,
      truncated: false,
    },
    bindings: {
      action: `action-${"a".repeat(120)}-ACTION-END-${id}`,
      context: `context-${id}`,
      policy: `policy-${id}`,
      decision: `decision-${"d".repeat(120)}-DECISION-END-${id}`,
    },
  };
  return {
    ...request,
    approvalId: `approval-${id}`,
    rationale: `Untrusted command rationale ${id}: inspect the requested output.`,
  };
}

function state(
  nextApproval: CommandApprovalViewState["approval"],
  mode: CommandApprovalViewState["settings"]["mode"] = "always-ask",
  grants: CommandApprovalViewState["settings"]["grants"] = [
    {
      id: "grant-active",
      executable: "/usr/bin/env",
      directory: "/workspace/project",
      requireUserApproval: true,
      revoked: false,
    },
    {
      id: "grant-revoked",
      executable: "/usr/bin/git",
      directory: "/workspace/project",
      requireUserApproval: false,
      revoked: true,
    },
  ],
): CommandApprovalViewState {
  const reviewer = {
    provider: "openai-responses",
    model: "separate-review-model",
    credentialReference: "private-credential-reference",
  };
  return {
    approval: nextApproval,
    settings: {
      mode,
      reviewer,
      grants,
    },
    status: nextApproval
      ? "Waiting for a trusted user decision"
      : "No command approval is pending.",
    pendingDecision: false,
    stopStatus: "running; not requested",
  };
}

function recordDecision(
  decisions: Decision[],
  decision: Decision["decision"],
  target: CommandApprovalDecisionTarget,
): void {
  assert.equal(Object.isFrozen(target), true);
  assert.equal(Object.isFrozen(target.execution), true);
  decisions.push({ decision, target });
}

function renderView(
  view: CommandApprovalView,
  actions: CommandApprovalView["actions"] = view.actions,
  viewport: { readonly columns: number; readonly rows: number } = { columns: 100, rows: 30 },
): TestRenderer {
  return renderReactView(view.source, { viewport, actions });
}

function visibleButton(renderer: TestRenderer, name: string) {
  const button = renderer.screen.getByRole("button", { name });
  assert.ok(button.node?.bounds, `${name} must have visible native bounds`);
  assert.ok(button.node.bounds.width > 0 && button.node.bounds.height > 0);
  return button;
}

async function press(renderer: TestRenderer, key: string) {
  const result = await renderer.user.keyboard(key);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.received.join(", ")}`);
  await renderer.user.idle();
  return result.value;
}

type PressReceipt = Awaited<ReturnType<typeof press>>;

async function focus(renderer: TestRenderer, nodeId: string): Promise<void> {
  for (let attempt = 0; attempt < 32 && renderer.screen.queryFocused() !== nodeId; attempt += 1) {
    await press(renderer, "Tab");
  }
  renderer.screen.assertFocus(nodeId);
}

function scrollPlacement(renderer: TestRenderer, nodeId: string) {
  const placement = renderer.native.applied.geometry?.placements.find(
    (candidate) => candidate.node === nodeId,
  );
  assert.ok(placement, "native geometry must include command approval details");
  return placement;
}

async function collectDisclosureRows(renderer: TestRenderer, nodeId: string): Promise<string[]> {
  const captureDisclosure = () => {
    const placement = scrollPlacement(renderer, nodeId);
    assert.ok(placement.contentRect.width > 0);
    assert.ok(placement.contentRect.height > 0);
    return {
      frame: renderer.screen.captureText(),
      contentRect: placement.contentRect,
      scrollExtent: placement.scrollExtent,
      scrollOffset: placement.scrollOffset,
    };
  };
  const frames = [captureDisclosure()];
  assert.equal(frames[0]?.scrollOffset.rows, 0);
  for (let step = 0; step < 256; step += 1) {
    const before = frames.at(-1);
    assert.ok(before);
    const maxRow = Math.max(0, before.scrollExtent.height - before.contentRect.height);
    if (before.scrollOffset.rows >= maxRow) break;
    const input = await press(renderer, "PageDown");
    assertKeyboardCommand(input, "command-approval.scroll");
    const after = captureDisclosure();
    assert.ok(after.scrollOffset.rows <= maxRow);
    assert.ok(after.scrollOffset.rows > before.scrollOffset.rows);
    frames.push(after);
  }
  const bottom = frames.at(-1);
  assert.ok(bottom);
  assert.equal(
    bottom.scrollOffset.rows,
    Math.max(0, bottom.scrollExtent.height - bottom.contentRect.height),
    "keyboard scrolling must reach the measured disclosure bottom",
  );

  const rowsByOffset = new Map<number, string>();
  for (const { frame, contentRect, scrollOffset } of frames) {
    const screenRows = frame.split(/\r?\n/u);
    for (let row = 0; row < contentRect.height; row += 1) {
      const logicalRow = scrollOffset.rows + row;
      const cells =
        screenRows[contentRect.row + row]?.slice(
          contentRect.column,
          contentRect.column + contentRect.width,
        ) ?? "";
      const visibleCells = cells.trimEnd();
      const previous = rowsByOffset.get(logicalRow);
      if (previous !== undefined) assert.equal(previous, visibleCells);
      else rowsByOffset.set(logicalRow, visibleCells);
    }
  }
  const orderedRows = [...rowsByOffset.entries()].toSorted(([left], [right]) => left - right);
  assert.equal(orderedRows.length, bottom.scrollExtent.height);
  for (let row = 0; row < bottom.scrollExtent.height; row += 1) {
    assert.equal(orderedRows[row]?.[0], row, `native disclosure row ${row} must be visible`);
  }
  return orderedRows.map(([, cells]) => cells);
}

async function scrollToBottom(renderer: TestRenderer, nodeId: string): Promise<readonly string[]> {
  const frames = [renderer.screen.captureText()];
  for (let step = 0; step < 256; step += 1) {
    const placement = scrollPlacement(renderer, nodeId);
    const maxRow = Math.max(0, placement.scrollExtent.height - placement.contentRect.height);
    if (placement.scrollOffset.rows >= maxRow) return frames;
    assert.ok(placement.contentRect.height > 0, "measured details height must be positive");
    const overlapRows = Math.min(2, Math.max(0, placement.contentRect.height - 1));
    const pageStride = Math.max(1, placement.contentRect.height - overlapRows);
    const expectedRow = Math.min(maxRow, placement.scrollOffset.rows + pageStride);
    const input = await press(renderer, "PageDown");
    assertKeyboardCommand(input, "command-approval.scroll");
    const applied = scrollPlacement(renderer, nodeId);
    assert.equal(
      applied.scrollOffset.rows,
      expectedRow,
      JSON.stringify({ frame: renderer.screen.captureText(), before: placement, after: applied }),
    );
    assert.ok(applied.scrollOffset.rows > placement.scrollOffset.rows);
    assert.ok(
      placement.contentRect.height - (applied.scrollOffset.rows - placement.scrollOffset.rows) >=
        overlapRows,
      "the next page must retain overlapping disclosure rows",
    );
    frames.push(renderer.screen.captureText());
  }
  const placement = scrollPlacement(renderer, nodeId);
  assert.equal(
    placement.scrollOffset.rows,
    Math.max(0, placement.scrollExtent.height - placement.contentRect.height),
    "native scroll must reach all command approval details",
  );
  return frames;
}

async function scrollToTop(renderer: TestRenderer, nodeId: string): Promise<void> {
  for (let step = 0; step < 256; step += 1) {
    const placement = scrollPlacement(renderer, nodeId);
    if (placement.scrollOffset.rows === 0) return;
    assert.ok(placement.contentRect.height > 0, "measured details height must be positive");
    const overlapRows = Math.min(2, Math.max(0, placement.contentRect.height - 1));
    const pageStride = Math.max(1, placement.contentRect.height - overlapRows);
    const expectedRow = Math.max(0, placement.scrollOffset.rows - pageStride);
    const input = await press(renderer, "PageUp");
    assertKeyboardCommand(input, "command-approval.scroll");
    const applied = scrollPlacement(renderer, nodeId);
    assert.equal(
      applied.scrollOffset.rows,
      expectedRow,
      JSON.stringify({ frame: renderer.screen.captureText(), before: placement, after: applied }),
    );
    assert.ok(applied.scrollOffset.rows < placement.scrollOffset.rows);
    assert.ok(
      placement.contentRect.height - (placement.scrollOffset.rows - applied.scrollOffset.rows) >=
        overlapRows,
      "the previous page must retain overlapping disclosure rows",
    );
  }
  assert.equal(scrollPlacement(renderer, nodeId).scrollOffset.rows, 0);
}

function assertKeyboardCommand(result: PressReceipt, commandId: string): void {
  assert.equal(result.command?.commandId, commandId);
}

function assertClickCommand(result: ClickResult, commandId: string): void {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.received.join(", ")}`);
  assert.equal(result.value.command?.commandId, commandId);
}

function registeredGrantRoute(renderer: TestRenderer, nodeId: string): string {
  const targets = renderer.output.interaction.commandTargets.filter(
    (target) =>
      target.nodeId.toString() === nodeId &&
      target.semanticCommandId === "command-approval.grant.revoke",
  );
  assert.equal(targets.length, 1, "grant must have one registered public command target");
  assert.ok(targets[0]);
  return targets[0].commandId;
}

/** Cell text without wrapping whitespace or the approval card's box border. */
function normalizedCells(text: string): string {
  return text.replace(/[\s│╭╮╰╯─]/gu, "");
}

void test("command approval presentation preserves bound targets and mode semantics", async () => {
  const initialApproval = approval("first", "COMMAND-TAIL-first");
  assert.ok(initialApproval);
  const initialActionProjection = { ...initialApproval.action };
  const presentedInitialApproval = { ...initialApproval, action: initialActionProjection };
  let current = state(presentedInitialApproval);
  const decisions: Decision[] = [];
  const modeChanges: string[] = [];
  const view = createCommandApprovalView(current, {
    approve: (target) => recordDecision(decisions, "approve", target),
    deny: (target) => recordDecision(decisions, "deny", target),
    selectMode: (mode) => {
      modeChanges.push(mode);
    },
    revokeGrant: () => {},
  });
  const baseApprove = view.actions["command-approval.approve"];
  let captureOnlyApprove = true;
  let retainedContext: UIActionContext | null = null;
  const actions: CommandApprovalView["actions"] = {
    ...view.actions,
    "command-approval.approve": async (context) => {
      retainedContext = context;
      if (captureOnlyApprove) {
        captureOnlyApprove = false;
        return;
      }
      await baseApprove(context);
    },
  };
  const renderer = renderView(view, actions);

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 100);
    assert.equal(renderer.native.applied.rows, 30);
    assert.ok(renderer.screen.captureText().includes("Always ask (default)"));
    assert.ok(renderer.screen.captureText().includes("Auto-approve"));
    assert.ok(renderer.screen.captureText().includes("Approve all (danger)"));
    assert.ok(renderer.screen.captureText().includes("separate-review-model"));
    assert.ok(!renderer.screen.captureText().includes("private-credential-reference"));

    const details = renderer.screen.getByRole("region", { name: "command approval details" });
    assert.ok(details.nodeId);
    const preTruncation = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this exact command"),
    );
    assertClickCommand(preTruncation, "command-approval.approve");
    const capturedBeforeTruncation = retainedContext;
    assert.ok(capturedBeforeTruncation);
    Object.defineProperty(initialActionProjection, "truncated", { value: true });
    await view.actions["command-approval.approve"](capturedBeforeTruncation);
    assert.deepEqual(decisions, []);
    current = state(presentedInitialApproval);
    view.update(current);
    await renderer.user.idle();
    await view.actions["command-approval.approve"](capturedBeforeTruncation);
    assert.deepEqual(decisions, []);

    await focus(renderer, details.nodeId);
    const initialScroll = scrollPlacement(renderer, details.nodeId);
    assert.ok(initialScroll.scrollExtent.height > initialScroll.contentRect.height);
    const originalOffset = initialScroll.scrollOffset.rows;
    const firstDown = await press(renderer, "ArrowDown");
    assert.equal(firstDown.command?.commandId, "command-approval.scroll");
    assert.ok(scrollPlacement(renderer, details.nodeId).scrollOffset.rows > originalOffset);
    let truncationFrame = renderer.screen.captureText();
    for (let step = 0; step < 160 && !truncationFrame.includes("review is incomplete"); step += 1) {
      const input = await press(renderer, "ArrowDown");
      assert.equal(input.command?.commandId, "command-approval.scroll");
      truncationFrame = renderer.screen.captureText();
    }
    assert.ok(truncationFrame.includes("review is incomplete"), truncationFrame);
    assert.equal(visibleButton(renderer, "Approve this exact command").node?.state.disabled, true);
    assert.equal(visibleButton(renderer, "Deny this exact command").node?.state.disabled, false);
    const deniedTruncated = await renderer.user.clickTarget(
      visibleButton(renderer, "Deny this exact command"),
    );
    assertClickCommand(deniedTruncated, "command-approval.deny");
    assert.deepEqual(decisions, [
      {
        decision: "deny",
        target: {
          approvalId: "approval-first",
          callId: "call-first",
          execution: {
            profileId: "profile-first",
            runId: "run-first",
            generation: "generation-first",
            configRevision: "config-first",
          },
          binding: `decision-${"d".repeat(120)}-DECISION-END-first`,
        },
      },
    ]);
    view.update(state(null));
    await renderer.user.idle();
    current = state(initialApproval);
    view.update(current);
    await renderer.user.idle();

    await focus(renderer, details.nodeId);
    const wideDisclosure = (await collectDisclosureRows(renderer, details.nodeId)).join("\n");
    const normalizedDisclosure = normalizedCells(wideDisclosure);
    const expectedWorkingDirectory = `/workspace/${"command-review-".repeat(12)}first`;
    const expectedArgv = `Argv: ${JSON.stringify([
      "--token",
      "[redacted]",
      `--output=${"piece-".repeat(90)}COMMAND-TAIL-first`,
    ])}`;
    for (const field of [
      "COMMAND-TAIL-first",
      "Executable: /usr/bin/env",
      "API_TOKEN",
      "[redacted]",
      "Untrusted rationale:",
      "Profile: profile-first",
      "Run: run-first",
      "Generation: generation-first",
      "Configuration: config-first",
      "Mode at admission: Always ask (default)",
      "Approval reason: always-ask",
      "Sensitive command values were redacted",
    ]) {
      assert.ok(
        normalizedDisclosure.includes(normalizedCells(field)),
        `command disclosure must show ${field}`,
      );
    }
    for (const field of [
      expectedArgv,
      `Action binding: action-${"a".repeat(120)}-ACTION-END-first`,
      `Decision binding: decision-${"d".repeat(120)}-DECISION-END-first`,
    ]) {
      assert.ok(
        normalizedDisclosure.includes(normalizedCells(field)),
        `complete command disclosure must show ${field}`,
      );
    }
    assert.ok(
      normalizedDisclosure.includes(
        normalizedCells(`Working directory: ${expectedWorkingDirectory}`),
      ),
      wideDisclosure,
    );
    const bottomPlacement = scrollPlacement(renderer, details.nodeId);
    assert.equal(
      bottomPlacement.scrollOffset.rows,
      Math.max(0, bottomPlacement.scrollExtent.height - bottomPlacement.contentRect.height),
    );
    const home = await press(renderer, "Home");
    assertKeyboardCommand(home, "command-approval.scroll");
    assert.equal(scrollPlacement(renderer, details.nodeId).scrollOffset.rows, 0);
    const end = await press(renderer, "End");
    assertKeyboardCommand(end, "command-approval.scroll");
    const endPlacement = scrollPlacement(renderer, details.nodeId);
    assert.equal(
      endPlacement.scrollOffset.rows,
      Math.max(0, endPlacement.scrollExtent.height - endPlacement.contentRect.height),
    );

    await scrollToTop(renderer, details.nodeId);
    const autoMode = await renderer.user.clickTarget(
      visibleButton(renderer, "Select Auto-approve mode"),
    );
    assertClickCommand(autoMode, "command-approval.mode.auto-approve");
    assert.deepEqual(modeChanges, ["auto-approve"]);
    current = state(initialApproval, "auto-approve");
    view.update(current);
    await renderer.user.idle();
    await focus(renderer, details.nodeId);
    const reviewerFrames = await scrollToBottom(renderer, details.nodeId);
    const reviewerDisclosure = reviewerFrames.join("\n");
    assert.ok(reviewerDisclosure.includes("Selected: Auto-approve"));
    assert.ok(reviewerDisclosure.includes("openai-responses"));
    assert.ok(reviewerDisclosure.includes("separate-review-model"));
    assert.ok(!reviewerDisclosure.includes("private-credential-reference"));
    await scrollToTop(renderer, details.nodeId);

    const approveAllMode = visibleButton(renderer, "Select Approve all (danger) mode");
    const approveAllModeNodeId = approveAllMode.nodeId;
    assert.ok(approveAllModeNodeId);
    await focus(renderer, approveAllModeNodeId);
    const approveAll = await press(renderer, "Enter");
    assertKeyboardCommand(approveAll, "command-approval.mode.approve-all");
    assert.deepEqual(modeChanges, ["auto-approve", "approve-all"]);
    current = state(initialApproval, "approve-all");
    view.update(current);
    await renderer.user.idle();
    const dangerFrame = renderer.screen.captureText();
    const dangerText =
      "DANGER: This skips per-command human and model review only. Runtime hard denials, current authority and revocation, action binding, resource limits, and sandbox policy still apply.";
    assert.ok(normalizedCells(dangerFrame).includes(normalizedCells(dangerText)), dangerFrame);

    await scrollToTop(renderer, details.nodeId);
    const alwaysAsk = await renderer.user.clickTarget(
      visibleButton(renderer, "Select Always ask (default) mode"),
    );
    assertClickCommand(alwaysAsk, "command-approval.mode.always-ask");
    assert.deepEqual(modeChanges, ["auto-approve", "approve-all", "always-ask"]);
    current = state(initialApproval);
    view.update(current);
    await renderer.user.idle();
    await focus(renderer, details.nodeId);
    const compact = await renderer.user.resize({ columns: 54, rows: 20 });
    assert.ok(compact.ok);
    await renderer.user.idle();
    assert.equal(renderer.native.applied.columns, 54);
    assert.equal(renderer.native.applied.rows, 20);
    visibleButton(renderer, "Approve this exact command");
    visibleButton(renderer, "Deny this exact command");
    renderer.screen.assertFocus(details.nodeId);
    const escape = await press(renderer, "Escape");
    assert.equal(escape.command?.commandId ?? null, null);
    assert.equal(current.approval?.approvalId, "approval-first");
  } finally {
    renderer.dispose();
    view.dispose();
  }
});

void test("command approval compact replacement preserves bound targets", async () => {
  const sourceApproval = approval("source", "COMMAND-TAIL-source");
  const nextApproval = approval("next", "COMMAND-TAIL-next");
  assert.ok(sourceApproval && nextApproval);
  let current = state(sourceApproval);
  const decisions: Decision[] = [];
  const view = createCommandApprovalView(current, {
    approve: (target) => recordDecision(decisions, "approve", target),
    deny: (target) => recordDecision(decisions, "deny", target),
    selectMode: () => {},
    revokeGrant: () => {},
  });
  let replaceBeforeDecision = true;
  let staleContext: UIActionContext | null = null;
  let latestApprovalContext: UIActionContext | null = null;
  const approve = view.actions["command-approval.approve"];
  const actions: CommandApprovalView["actions"] = {
    ...view.actions,
    "command-approval.approve": async (context) => {
      latestApprovalContext = context;
      if (replaceBeforeDecision) {
        replaceBeforeDecision = false;
        staleContext = context;
        current = state(nextApproval);
        view.update(current);
      }
      await approve(context);
    },
  };
  const renderer = renderView(view, actions, { columns: 54, rows: 20 });

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    const staleClick = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this exact command"),
    );
    assertClickCommand(staleClick, "command-approval.approve");
    await renderer.user.idle();
    assert.deepEqual(decisions, []);
    assert.ok(staleContext);
    await approve(staleContext);
    assert.deepEqual(decisions, []);

    const details = renderer.screen.getByRole("region", { name: "command approval details" });
    assert.ok(details.nodeId);
    await focus(renderer, details.nodeId);
    const refreshedRows = await collectDisclosureRows(renderer, details.nodeId);
    const refreshedDisclosure = refreshedRows.join("");
    const normalizedReplacement = normalizedCells(refreshedDisclosure);
    for (const field of [
      "COMMAND-TAIL-next",
      "Profile: profile-next",
      "Run: run-next",
      "Generation: generation-next",
      "Configuration: config-next",
    ]) {
      assert.ok(
        normalizedReplacement.includes(normalizedCells(field)),
        `replacement disclosure must show ${field}`,
      );
    }
    for (const field of [
      `Argv: ${JSON.stringify([
        "--token",
        "[redacted]",
        `--output=${"piece-".repeat(90)}COMMAND-TAIL-next`,
      ])}`,
      `Action binding: action-${"a".repeat(120)}-ACTION-END-next`,
      `Decision binding: decision-${"d".repeat(120)}-DECISION-END-next`,
    ]) {
      assert.ok(
        normalizedReplacement.includes(normalizedCells(field)),
        `replacement must show complete command disclosure ${field}`,
      );
    }
    assert.ok(!normalizedReplacement.includes(normalizedCells("COMMAND-TAIL-source")));
    assert.ok(!normalizedReplacement.includes(normalizedCells("Profile: profile-source")));

    const approveButton = visibleButton(renderer, "Approve this exact command");
    assert.ok(approveButton.nodeId);
    await focus(renderer, approveButton.nodeId);
    const accepted = await press(renderer, "Enter");
    assertKeyboardCommand(accepted, "command-approval.approve");
    assert.deepEqual(decisions, [
      {
        decision: "approve",
        target: {
          approvalId: "approval-next",
          callId: "call-next",
          execution: {
            profileId: "profile-next",
            runId: "run-next",
            generation: "generation-next",
            configRevision: "config-next",
          },
          binding: `decision-${"d".repeat(120)}-DECISION-END-next`,
        },
      },
    ]);
    await renderer.user.idle();
    assert.equal(visibleButton(renderer, "Approve this exact command").node?.state.disabled, true);
    assert.equal(visibleButton(renderer, "Deny this exact command").node?.state.disabled, true);
    if (!latestApprovalContext)
      throw new Error("replacement approval did not retain native context");
    await approve(latestApprovalContext);
    assert.equal(decisions.length, 1, "a bound approval cannot be submitted twice");
  } finally {
    renderer.dispose();
    view.dispose();
  }
});

void test("command approval grants remain reachable and single-submit", async () => {
  const clearApproval = approval("clear", "CLEAR-COMMAND");
  assert.ok(clearApproval);
  let current = state(clearApproval);
  const decisions: Decision[] = [];
  const revokedGrants: string[] = [];
  const view = createCommandApprovalView(current, {
    approve: (target) => recordDecision(decisions, "approve", target),
    deny: (target) => recordDecision(decisions, "deny", target),
    selectMode: () => {},
    revokeGrant: (id) => {
      revokedGrants.push(id);
    },
  });
  let captureApprovalOnly = true;
  let retainedApprovalContext: UIActionContext | null = null;
  const lastGrantContextCapture: { value: UIActionContext | null } = { value: null };
  const approve = view.actions["command-approval.approve"];
  const revoke = view.actions["command-approval.grant.revoke"];
  const actions: CommandApprovalView["actions"] = {
    ...view.actions,
    "command-approval.approve": async (context) => {
      retainedApprovalContext = context;
      if (captureApprovalOnly) {
        captureApprovalOnly = false;
        return;
      }
      await approve(context);
    },
    "command-approval.grant.revoke": async (context) => {
      lastGrantContextCapture.value = context;
      await revoke(context);
    },
  };
  const renderer = renderView(view, actions, { columns: 54, rows: 20 });

  try {
    const capturedApproval = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this exact command"),
    );
    assertClickCommand(capturedApproval, "command-approval.approve");
    const staleApproval = retainedApprovalContext;
    assert.ok(staleApproval);
    current = state(null);
    view.update(current);
    await renderer.user.idle();
    assert.ok(renderer.screen.captureText().includes("No pending command approval"));
    assert.ok(!renderer.screen.captureText().includes("CLEAR-COMMAND"));
    await approve(staleApproval);
    assert.deepEqual(decisions, []);

    const revokedGrant = {
      id: "grant-revoked",
      executable: "/usr/bin/git",
      directory: "/workspace/project",
      requireUserApproval: false,
      revoked: true,
    };
    const overflowGrants = [
      revokedGrant,
      ...Array.from({ length: 12 }, (_, index) => ({
        id: `grant-overflow-${index}`,
        executable: `/usr/bin/command-${index}`,
        directory: `/workspace/${"nested-grant-directory/".repeat(5)}${index}`,
        requireUserApproval: index % 2 === 0,
        revoked: false,
      })),
    ];
    current = state(null, "always-ask", overflowGrants);
    view.update(current);
    await renderer.user.idle();
    const details = renderer.screen.getByRole("region", { name: "command approval details" });
    assert.ok(details.nodeId);
    await focus(renderer, details.nodeId);
    const initialPlacement = scrollPlacement(renderer, details.nodeId);
    assert.ok(initialPlacement.scrollExtent.height > initialPlacement.contentRect.height);
    const initialOffset = initialPlacement.scrollOffset.rows;
    const firstDown = await press(renderer, "ArrowDown");
    assert.equal(firstDown.command?.commandId, "command-approval.scroll");
    assert.ok(scrollPlacement(renderer, details.nodeId).scrollOffset.rows > initialOffset);
    const frames = await scrollToBottom(renderer, details.nodeId);
    const disclosure = frames.join("\n");
    assert.ok(disclosure.includes("Status: revoked"));
    assert.ok(disclosure.includes("grant-overflow-11"));
    assert.ok(normalizedCells(disclosure).includes(normalizedCells("User approval required: no")));
    const revokeButton = visibleButton(renderer, "Revoke grant grant-overflow-11");
    assert.ok(revokeButton.nodeId);
    const revokeRoute = registeredGrantRoute(renderer, revokeButton.nodeId);
    const lastRevoke = await renderer.user.clickTarget(revokeButton);
    assertClickCommand(lastRevoke, revokeRoute);
    assert.deepEqual(revokedGrants, ["grant-overflow-11"]);
    const lastGrantContext = lastGrantContextCapture.value;
    if (lastGrantContext === null)
      throw new Error("grant revocation did not retain native context");
    assert.equal(lastGrantContext.commandId, "command-approval.grant.revoke");
    assert.equal(lastGrantContext.nodeId, revokeButton.nodeId);
    assert.equal(lastGrantContext.inputRoute, "pointer");
    assert.equal(
      visibleButton(renderer, "Revoke grant grant-overflow-11").node?.state.disabled,
      true,
    );
    await revoke(lastGrantContext);
    assert.deepEqual(revokedGrants, ["grant-overflow-11"]);
  } finally {
    renderer.dispose();
    view.dispose();
  }
});

void test("command approval callback recovery and disposal reject stale contexts", async () => {
  const recoveryApproval = approval("recovery", "RECOVERY-COMMAND");
  const disposeApproval = approval("dispose", "DISPOSAL-COMMAND");
  assert.ok(recoveryApproval && disposeApproval);
  let current = state(recoveryApproval);
  const decisions: Decision[] = [];
  const modeChanges: string[] = [];
  const revokedGrants: string[] = [];
  const privateFailure = "private-transport-detail";
  let rejectNextApproval = true;
  const view = createCommandApprovalView(current, {
    approve: async (target) => {
      recordDecision(decisions, "approve", target);
      if (rejectNextApproval) {
        rejectNextApproval = false;
        throw new Error(privateFailure);
      }
    },
    deny: (target) => recordDecision(decisions, "deny", target),
    selectMode: (mode) => {
      modeChanges.push(mode);
    },
    revokeGrant: (id) => {
      revokedGrants.push(id);
    },
  });
  let captureOnlyMode = false;
  let captureOnlyApprove = false;
  let captureOnlyDeny = false;
  let captureOnlyGrant = false;
  let failedContext: UIActionContext | null = null;
  let disposeApproveContext: UIActionContext | null = null;
  let disposeDenyContext: UIActionContext | null = null;
  let disposeModeContext: UIActionContext | null = null;
  const disposeGrantContextCapture: { value: UIActionContext | null } = { value: null };
  let disposeScrollContext: UIActionContext | null = null;
  const viewActions = view.actions;
  const actions: CommandApprovalView["actions"] = {
    ...viewActions,
    "command-approval.approve": async (context) => {
      failedContext = context;
      if (captureOnlyApprove) {
        captureOnlyApprove = false;
        disposeApproveContext = context;
        return;
      }
      await viewActions["command-approval.approve"](context);
    },
    "command-approval.deny": async (context) => {
      if (captureOnlyDeny) {
        captureOnlyDeny = false;
        disposeDenyContext = context;
        return;
      }
      await viewActions["command-approval.deny"](context);
    },
    "command-approval.scroll": (context) => {
      disposeScrollContext = context;
      return viewActions["command-approval.scroll"](context);
    },
    "command-approval.mode.auto-approve": async (context) => {
      if (captureOnlyMode) {
        captureOnlyMode = false;
        disposeModeContext = context;
        return;
      }
      await viewActions["command-approval.mode.auto-approve"](context);
    },
    "command-approval.grant.revoke": async (context) => {
      if (captureOnlyGrant) {
        captureOnlyGrant = false;
        disposeGrantContextCapture.value = context;
        return;
      }
      await viewActions["command-approval.grant.revoke"](context);
    },
  };
  const renderer = renderView(view, actions, { columns: 54, rows: 20 });

  try {
    const failed = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this exact command"),
    );
    assertClickCommand(failed, "command-approval.approve");
    await renderer.user.idle();
    assert.equal(decisions.length, 1);
    assert.equal(visibleButton(renderer, "Approve this exact command").node?.state.disabled, true);
    const failureFrame = renderer.screen.captureText();
    const expectedFailure =
      "The runtime did not confirm this command decision; refresh trusted state before retrying.";
    assert.ok(
      normalizedCells(failureFrame).includes(normalizedCells(expectedFailure)),
      failureFrame,
    );
    assert.ok(!failureFrame.includes(privateFailure));

    current = state(recoveryApproval);
    view.update(current);
    await renderer.user.idle();
    assert.equal(visibleButton(renderer, "Approve this exact command").node?.state.disabled, true);
    assert.equal(decisions.length, 1);
    if (!failedContext) throw new Error("failed submission did not retain native context");
    view.update(current, { reconciled: true });
    await renderer.user.idle();
    assert.equal(visibleButton(renderer, "Approve this exact command").node?.state.disabled, false);
    await viewActions["command-approval.approve"](failedContext);
    assert.equal(decisions.length, 1, "old failure context cannot retry after reconciliation");
    const retryButton = visibleButton(renderer, "Approve this exact command");
    assert.ok(retryButton.nodeId);
    await focus(renderer, retryButton.nodeId);
    const retried = await press(renderer, "Enter");
    assertKeyboardCommand(retried, "command-approval.approve");
    assert.equal(decisions.length, 2);
    assert.deepEqual(decisions[1], {
      decision: "approve",
      target: {
        approvalId: "approval-recovery",
        callId: "call-recovery",
        execution: {
          profileId: "profile-recovery",
          runId: "run-recovery",
          generation: "generation-recovery",
          configRevision: "config-recovery",
        },
        binding: `decision-${"d".repeat(120)}-DECISION-END-recovery`,
      },
    });

    const disposalGrant = {
      id: "grant-dispose",
      executable: "/usr/bin/disposal-command",
      directory: "/workspace/disposal",
      requireUserApproval: true,
      revoked: false,
    };
    current = state(disposeApproval, "always-ask", [disposalGrant]);
    view.update(current);
    await renderer.user.idle();
    captureOnlyMode = true;
    const capturedMode = await renderer.user.clickTarget(
      visibleButton(renderer, "Select Auto-approve mode"),
    );
    assertClickCommand(capturedMode, "command-approval.mode.auto-approve");
    captureOnlyApprove = true;
    const capturedApprove = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this exact command"),
    );
    assertClickCommand(capturedApprove, "command-approval.approve");
    captureOnlyDeny = true;
    const capturedDeny = await renderer.user.clickTarget(
      visibleButton(renderer, "Deny this exact command"),
    );
    assertClickCommand(capturedDeny, "command-approval.deny");
    const details = renderer.screen.getByRole("region", { name: "command approval details" });
    assert.ok(details.nodeId);
    await focus(renderer, details.nodeId);
    await scrollToBottom(renderer, details.nodeId);
    captureOnlyGrant = true;
    const disposeGrantButton = visibleButton(renderer, "Revoke grant grant-dispose");
    assert.ok(disposeGrantButton.nodeId);
    const disposeGrantRoute = registeredGrantRoute(renderer, disposeGrantButton.nodeId);
    const capturedGrant = await renderer.user.clickTarget(disposeGrantButton);
    assertClickCommand(capturedGrant, disposeGrantRoute);
    const disposeGrantContext = disposeGrantContextCapture.value;
    if (!disposeGrantContext) throw new Error("disposal grant did not retain native context");
    assert.equal(disposeGrantContext.commandId, "command-approval.grant.revoke");
    assert.equal(disposeGrantContext.nodeId, disposeGrantButton.nodeId);
    assert.equal(disposeGrantContext.inputRoute, "pointer");
    assert.ok(
      disposeModeContext &&
        disposeApproveContext &&
        disposeDenyContext &&
        disposeGrantContext &&
        disposeScrollContext,
    );
    const callbackCounts = [decisions.length, modeChanges.length, revokedGrants.length];
    const sourceRevision = view.source.getSnapshot();
    view.source.dispose();
    view.dispose();
    view.update(state(null, "approve-all"), { reconciled: true });
    await viewActions["command-approval.approve"](disposeApproveContext);
    await viewActions["command-approval.deny"](disposeDenyContext);
    await viewActions["command-approval.mode.auto-approve"](disposeModeContext);
    await viewActions["command-approval.grant.revoke"](disposeGrantContext);
    viewActions["command-approval.scroll"](disposeScrollContext);
    assert.deepEqual([decisions.length, modeChanges.length, revokedGrants.length], callbackCounts);
    assert.equal(view.source.getSnapshot(), sourceRevision);
  } finally {
    renderer.dispose();
    view.dispose();
  }
});

void test("command approval decisions fit a parent smaller than the logical viewport", async () => {
  const decisions: Decision[] = [];
  const request = approval("parent", "PARENT-END");
  const view = createCommandApprovalView(state(request, "always-ask", []), {
    approve: (target) => recordDecision(decisions, "approve", target),
    deny: (target) => recordDecision(decisions, "deny", target),
    selectMode: () => {},
    revokeGrant: () => {},
  });
  const source = allocatedParent(view, { columns: 73, rows: 35 });
  const renderer = renderNode(source, {
    viewport: { columns: 100, rows: 47 },
    actions: view.actions,
  });
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    for (const name of ["Approve this exact command", "Deny this exact command"]) {
      const button = visibleButton(renderer, name);
      assert.equal(button.node?.state.disabled, false);
      const bounds = button.node?.bounds;
      assert.ok(bounds);
      assert.ok(bounds.column >= 0 && bounds.row >= 0);
      assert.ok(bounds.column + bounds.width <= 73, `${name} must fit the allocated width`);
      assert.ok(bounds.row + bounds.height <= 35, `${name} must fit the allocated height`);
    }
    const result = await renderer.user.clickTarget(
      visibleButton(renderer, "Approve this exact command"),
    );
    assertClickCommand(result, "command-approval.approve");
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0]?.decision, "approve");
    assert.equal(decisions[0]?.target.approvalId, request?.approvalId);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    view.dispose();
  }
});

void test("command approval decisions remain reachable in a tiny allocated parent", async () => {
  const request = approval("tiny", "TINY-END");
  assert.ok(request);
  const current = state(request, "approve-all");
  const decisions: Decision[] = [];
  const decisionContexts: UIActionContext[] = [];
  const view = createCommandApprovalView(current, {
    approve: (target) => recordDecision(decisions, "approve", target),
    deny: (target) => recordDecision(decisions, "deny", target),
    selectMode: () => {},
    revokeGrant: () => {},
  });
  const actions: CommandApprovalView["actions"] = {
    ...view.actions,
    "command-approval.approve": async (context) => {
      decisionContexts.push(context);
      await view.actions["command-approval.approve"](context);
    },
  };
  const source = allocatedParent(view, { columns: 40, rows: 3 });
  const renderer = renderNode(source, {
    viewport: { columns: 40, rows: 6 },
    actions,
  });

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 6);
    assert.equal(renderer.frame.columns, 40);
    assert.equal(renderer.frame.rows, 6);

    const details = renderer.screen.getByRole("region", { name: "command approval details" });
    const detailsNodeId = details.nodeId;
    assert.ok(detailsNodeId);
    const detailsBounds = details.node?.bounds;
    assert.ok(detailsBounds && detailsBounds.width > 0 && detailsBounds.height > 0);
    assert.ok(detailsBounds.column >= 0 && detailsBounds.row >= 0);
    assert.ok(detailsBounds.column + detailsBounds.width <= 40);
    assert.ok(detailsBounds.row + detailsBounds.height <= 3);

    for (const [name, text] of [
      ["Approve this exact command", "Approve command"],
      ["Deny this exact command", "Deny command"],
    ] as const) {
      const button = visibleButton(renderer, name);
      assert.equal(button.node?.state.disabled, false, `${name} must be actionable`);
      const bounds = button.node?.bounds;
      assert.ok(bounds);
      assert.equal(bounds.height, 1, `${name} must remain a one-row control`);
      assert.ok(bounds.column >= 0 && bounds.row >= 0);
      assert.ok(bounds.column + bounds.width <= 40, `${name} must fit the parent width`);
      assert.ok(bounds.row + bounds.height <= 3, `${name} must fit the parent height`);

      const spans = renderer.frame.spans.filter((span) => {
        if (
          span.row < bounds.row ||
          span.row >= bounds.row + bounds.height ||
          span.startColumn < bounds.column ||
          span.startColumn + span.width > bounds.column + bounds.width
        ) {
          return false;
        }
        for (let column = span.startColumn; column < span.startColumn + span.width; column += 1) {
          const cell = renderer.frame.cells[span.row * renderer.frame.columns + column];
          if (!cell || cell.kind === "empty" || cell.spanId !== span.id) return false;
        }
        return true;
      });
      assert.ok(
        spans
          .map((span) => span.text)
          .join("")
          .includes(text),
        `${name} must have visible native text in its bounds`,
      );
    }

    const initialPlacement = scrollPlacement(renderer, detailsNodeId);
    assert.ok(initialPlacement.contentRect.width > 0);
    assert.ok(initialPlacement.contentRect.height > 0);
    assert.ok(initialPlacement.scrollExtent.height > initialPlacement.contentRect.height);
    const approveBounds = visibleButton(renderer, "Approve this exact command").node?.bounds;
    assert.ok(approveBounds);
    assert.ok(
      initialPlacement.contentRect.row + initialPlacement.contentRect.height <= approveBounds.row,
      "the measured detail viewport must end above the pinned decision row",
    );
    await focus(renderer, detailsNodeId);
    const actualDisclosureRows = await collectDisclosureRows(renderer, detailsNodeId);
    const normalizedDisclosure = normalizedCells(actualDisclosureRows.join(""));
    const cwd = `/workspace/${"command-review-".repeat(12)}tiny`;
    const argv = `Argv: ${JSON.stringify([
      "--token",
      "[redacted]",
      `--output=${"piece-".repeat(90)}TINY-END`,
    ])}`;
    const bindings = `Call: call-tiny · Action binding: action-${"a".repeat(120)}-ACTION-END-tiny · Context binding: context-tiny · Policy binding: policy-tiny · Decision binding: decision-${"d".repeat(120)}-DECISION-END-tiny`;
    const environment = 'Environment: [{"key":"API_TOKEN","value":"[redacted]"}]';
    const rationale =
      "Untrusted rationale: Untrusted command rationale tiny: inspect the requested output.";
    const dangerWarning =
      "DANGER: This skips per-command human and model review only. Runtime hard denials, current authority and revocation, action binding, resource limits, and sandbox policy still apply.";

    const expectedFields = [
      "Command execution mode",
      "Always ask (default)",
      "Auto-approve",
      "Approve all (danger)",
      "Selected: Approve all (danger)",
      "Selected independent reviewer: openai-responses · separate-review-model",
      "Skips per-command human and model review; runtime hard gates still apply.",
      "Mode at admission: Always ask (default)",
      "Approval reason: always-ask",
      "Executable: /usr/bin/env",
      `Working directory: ${cwd}`,
      argv,
      environment,
      "Sensitive command values were redacted by the runtime.",
      rationale,
      "Profile: profile-tiny",
      "Run: run-tiny",
      "Generation: generation-tiny",
      "Configuration: config-tiny",
      bindings,
      "Grant: grant-active · Executable: /usr/bin/env · Directory: /workspace/project · User approval required: yes · Status: not revoked (reported)",
      "Grant: grant-revoked · Executable: /usr/bin/git · Directory: /workspace/project · User approval required: no · Status: revoked",
      "Runtime Stop status: running; not requested",
      "Waiting for a trusted user decision",
      "Mode: Approve all (danger)",
      "Decision: awaiting you",
      "Stop: running; not requested",
      dangerWarning,
    ];
    for (const field of expectedFields) {
      assert.ok(
        normalizedDisclosure.includes(normalizedCells(field)),
        `tiny command disclosure must include complete ${field}`,
      );
    }
    assert.ok(!normalizedDisclosure.includes("private-credential-reference"));

    const approveButton = visibleButton(renderer, "Approve this exact command");
    assert.ok(approveButton.nodeId);
    const click = await renderer.user.clickTarget(approveButton);
    assert.ok(click.ok);
    assert.equal(click.value.command?.commandId, "command-approval.approve");
    assert.equal(click.value.pointer?.activated, true);
    await renderer.user.idle();
    assert.deepEqual(decisions, [
      {
        decision: "approve",
        target: {
          approvalId: "approval-tiny",
          callId: "call-tiny",
          execution: {
            profileId: "profile-tiny",
            runId: "run-tiny",
            generation: "generation-tiny",
            configRevision: "config-tiny",
          },
          binding: `decision-${"d".repeat(120)}-DECISION-END-tiny`,
        },
      },
    ]);
    assert.equal(decisions.length, 1, "one centered pointer activation submits once");
    assert.equal(decisionContexts.length, 1);
    const decisionContext = decisionContexts[0];
    assert.ok(decisionContext);
    assert.equal(decisionContext.inputRoute, "pointer");
    assert.equal(decisionContext.commandId, "command-approval.approve");
    assert.equal(decisionContext.nodeId, approveButton.nodeId);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    view.dispose();
  }
});

void test("four command choices retain mode warnings and explicit all workspace risk", async () => {
  const current = state(approval("four", "tail"));
  const decisions: [CommandApprovalDecisionTarget, GrantDecision, DisplayedGrantChoice][] = [];
  const base = {
    family: "command" as const,
    executable: "/usr/bin/env",
    cwd: { kind: "exact" as const, path: "." },
    environmentDigest: "digest",
  };
  const view = createCommandApprovalView(current, {
    approve: () => assert.fail("old control"),
    deny: () => assert.fail("old control"),
    selectMode: () => {},
    revokeGrant: () => {},
    consent: {
      load: async (target) => ({
        approvalId: target.approvalId,
        profileId: target.execution.profileId,
        workspaceId: "workspace",
        incarnation: "i",
        epoch: 0,
        revision: "r",
        defaultOfferId: "exact",
        persistentUnavailableReason: null,
        offers: [
          {
            id: "exact",
            selector: { ...base, mode: "exact", argv: [] },
            scope: { kind: "workspace", workspaceId: "workspace" },
            highRisk: false,
            risk: "Exact argv cwd and environment",
          },
          {
            id: "positions",
            selector: { ...base, mode: "positions", argv: [] },
            scope: { kind: "workspace", workspaceId: "workspace" },
            highRisk: true,
            risk: "Per-position patterns widen future arguments",
          },
          {
            id: "program",
            selector: { ...base, mode: "program-in-folder" },
            scope: { kind: "workspace", workspaceId: "workspace" },
            highRisk: true,
            risk: "Any arguments run code with OS access",
          },
          {
            id: "all",
            selector: { ...base, mode: "exact", argv: [] },
            scope: { kind: "all-workspaces" },
            highRisk: true,
            risk: "Exact command across projects",
          },
        ],
      }),
      decide: async (...args) => {
        decisions.push(args);
      },
      invalidate: () => view.update(current),
    },
  });
  const renderer = renderView(view, view.actions, { columns: 120, rows: 100 });
  try {
    await renderer.user.idle();
    for (const name of [
      "Select Always ask (default) mode",
      "Select Auto-approve mode",
      "Select Approve all (danger) mode",
      `Granularity: exact (selected) · ${JSON.stringify({ ...base, mode: "exact", argv: [] })}`,
      `Granularity: positions · ${JSON.stringify({ ...base, mode: "positions", argv: [] })}`,
      `Granularity: program-in-folder · ${JSON.stringify({ ...base, mode: "program-in-folder" })}`,
      "Deny",
      "Allow Once — this operation only",
    ])
      assert.ok(renderer.screen.getByRole("button", { name }));
    await renderer.user.clickTarget(
      renderer.screen.getByRole("button", {
        name: "Always Allow — this profile in all workspaces",
      }),
    );
    await renderer.user.idle();
    assert.equal(decisions.length, 0);
    await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Confirm high-risk persistent grant" }),
    );
    await renderer.user.idle();
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0]?.[1], "always-all");
    assert.equal(decisions[0]?.[2].highRiskConfirmed, true);
  } finally {
    renderer.dispose();
    view.dispose();
  }
});
