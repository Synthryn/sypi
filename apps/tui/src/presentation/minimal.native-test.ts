import { enterNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "@sytui/testing";
import type { AppSource, SytuiMeasuredScroll } from "sytui";
import { parsePrivateNativeArguments, runPrivateNativeApplication } from "../main.tsx";
import { createPrivateProviderFixture } from "../../../../tests/fixtures/private-provider.ts";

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
          contentRect: placement.contentRect,
          scrollExtent: placement.scrollExtent,
          scrollOffset: placement.scrollOffset,
        }
      : null,
  };
}

function buttonVisual(renderer: ReturnType<typeof testRender>, name: string) {
  const button = renderer.screen.getByRole("button", { name });
  const bounds = button.node?.bounds;
  assert.ok(bounds);
  const styleIds = new Set(
    renderer.frame.spans
      .filter(
        (span) =>
          span.row >= bounds.row &&
          span.row < bounds.row + bounds.height &&
          span.startColumn < bounds.column + bounds.width &&
          span.startColumn + span.width > bounds.column,
      )
      .map(({ styleId }) => styleId),
  );
  const styles = [...styleIds]
    .map((id) => {
      const style = renderer.frame.styles.find((candidate) => candidate.id === id);
      assert.ok(style);
      return {
        foreground: style.foreground,
        background: style.background,
        attributes: style.attributes,
      };
    })
    .toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  assert.notEqual(styles.length, 0);
  return { bounds, styles };
}

void test(
  "minimal presentation retains complete shared controls",
  { timeout: 60_000 },
  async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-minimal-presentation-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    const allowedDirectory = join(workspaceDirectory, "allowed");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    mkdirSync(allowedDirectory, { mode: 0o700 });
    writeFileSync(join(allowedDirectory, "notes.txt"), "before\n", { mode: 0o600 });
    const provider = createPrivateProviderFixture({ holdFirstResponse: true });
    const parsed = parsePrivateNativeArguments([
      "--state-directory",
      stateDirectory,
      "--workspace",
      workspaceDirectory,
      "--ui",
      "minimal",
    ]);
    const visualEvidence: string[] = [];

    try {
      assert.equal(parsed.presentation, "minimal");
      assert.equal(parsed.fixtureProvider, false);
      if ("socketPath" in parsed.runtime) throw new Error("expected an owned runtime");

      await runPrivateNativeApplication({
        stateDirectory: parsed.runtime.stateDirectory,
        workspaceDirectory: parsed.runtime.workspaceDirectory,
        provider,
        grants: [{ id: "fixture-files", directory: "allowed", operations: ["read", "edit"] }],
        presentation: parsed.presentation,
        runUi: async (workspace) => {
          let detailsNodeId: string | null = null;
          const renderEvidence: {
            current: {
              readonly outerViewport: { readonly columns: number; readonly rows: number } | null;
              readonly measurement: ReturnType<typeof summarizeMeasurement>;
            } | null;
          } = { current: null };
          const source: AppSource<number> = {
            getSnapshot: () => workspace.source.getSnapshot(),
            subscribe: (listener) => workspace.source.subscribe(listener),
            render: (revision, context) => {
              if (detailsNodeId !== null) {
                renderEvidence.current = {
                  outerViewport: context?.viewport ?? null,
                  measurement: summarizeMeasurement(context?.measuredScrollFor?.(detailsNodeId)),
                };
              }
              return workspace.source.render(revision, context);
            },
            dispose: () => workspace.source.dispose(),
          };
          const renderer = testRender(source, {
            viewport: { columns: 40, rows: 24 },
            actions: workspace.actions,
          });
          await enterNativeWorkspace(workspace, renderer);
          const controls = ["Session", "Profiles", "Approvals", "Stop"] as const;

          function assertControls(columns: number, rows: number): string {
            assert.equal(renderer.native.acknowledgement.accepted, true);
            assert.equal(renderer.native.applied.columns, columns);
            assert.equal(renderer.native.applied.rows, rows);
            assert.equal(renderer.frame.columns, columns);
            assert.equal(renderer.frame.rows, rows);
            const capture = renderer.screen.captureText();
            const bounds = Object.fromEntries(
              controls.map((name) => {
                const visual = buttonVisual(renderer, name);
                const { column, row, width, height } = visual.bounds;
                assert.ok(width > 0 && height > 0);
                assert.ok(column >= 0 && row >= 0);
                assert.ok(column + width <= columns && row + height <= rows);
                assert.ok(capture.includes(name), `${name} is outside the rendered frame`);
                return [name, visual];
              }),
            );
            const composer = renderer.screen.queryByRole("textbox", { name: "Message input" })?.node
              ?.bounds;
            if (composer) {
              assert.ok(composer.width > 0 && composer.height > 0);
              assert.ok(composer.column >= 0 && composer.row >= 0);
              assert.ok(
                composer.column + composer.width <= columns &&
                  composer.row + composer.height <= rows,
              );
            }
            return JSON.stringify({
              viewport: `${columns}x${rows}`,
              text: capture,
              controls: bounds,
              composer,
            });
          }

          async function activateByKeyboard(name: (typeof controls)[number]): Promise<void> {
            const target = renderer.screen.getByRole("button", { name });
            assert.equal(target.node?.state.disabled, false);
            assert.ok(target.nodeId);
            for (
              let attempts = 0;
              attempts < 16 && renderer.screen.queryFocused() !== target.nodeId;
              attempts++
            ) {
              assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
              assert.equal((await renderer.user.idle()).ok, true);
            }
            assert.equal(renderer.screen.queryFocused(), target.nodeId);
            assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
            assert.equal((await renderer.user.idle()).ok, true);
          }

          async function focusStop(): Promise<void> {
            await focusButton("Stop");
          }

          async function focusApprovalDetails(): Promise<string> {
            const details = renderer.screen.getByRole("region", { name: "approval details" });
            assert.ok(details.nodeId);
            assert.ok(details.node?.bounds);
            detailsNodeId = details.nodeId;
            for (
              let attempts = 0;
              attempts < 16 && renderer.screen.queryFocused() !== details.nodeId;
              attempts++
            ) {
              assert.equal(
                (await renderer.user.keyboard({ key: "Tab", modifiers: ["shift"] })).ok,
                true,
              );
              assert.equal((await renderer.user.idle()).ok, true);
            }
            assert.equal(renderer.screen.queryFocused(), details.nodeId);
            return details.nodeId;
          }

          function approvalDetailsPlacement(nodeId: string) {
            const placement = renderer.native.applied.geometry?.placements.find(
              (candidate) => candidate.node === nodeId,
            );
            assert.ok(placement, "native geometry must contain the approval details region");
            return placement;
          }

          async function focusButton(name: string): Promise<void> {
            const button = renderer.screen.getByRole("button", { name });
            assert.equal(button.node?.state.disabled, false);
            assert.ok(button.nodeId);
            for (
              let attempts = 0;
              attempts < 16 && renderer.screen.queryFocused() !== button.nodeId;
              attempts++
            ) {
              assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
              assert.equal((await renderer.user.idle()).ok, true);
            }
            assert.equal(renderer.screen.queryFocused(), button.nodeId);
          }

          function waitForApproval(operation: "read" | "edit"): Promise<void> {
            return new Promise((resolve, reject) => {
              let unsubscribe: (() => void) | undefined;
              let checking = false;
              let dirty = false;
              let settled = false;
              const timeout = setTimeout(() => {
                finish(new Error("pending approval did not reach the native UI within 5 seconds"));
              }, 5_000);

              const finish = (error?: unknown): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                unsubscribe?.();
                if (error === undefined) resolve();
                else reject(error);
              };

              const inspect = (): void => {
                dirty = true;
                if (checking) return;
                checking = true;
                void (async () => {
                  try {
                    while (dirty) {
                      dirty = false;
                      const idle = await renderer.user.idle();
                      if (!idle.ok) throw new Error("native renderer did not become idle");
                      if (
                        workspace.getPendingApproval()?.operation === operation &&
                        renderer.screen.queryByRole("button", {
                          name: "Allow Once — this operation only",
                        })
                      ) {
                        finish();
                        return;
                      }
                    }
                    checking = false;
                  } catch (error) {
                    finish(error);
                  }
                })();
              };

              unsubscribe = workspace.source.subscribe(inspect);
              inspect();
            });
          }

          try {
            visualEvidence.push(`--- compact session ---\n${assertControls(40, 24)}`);
            assert.equal(
              renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
              true,
            );

            const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
            assert.equal((await renderer.user.clickTarget(composer)).ok, true);
            assert.equal((await renderer.user.text("draft survives presentation resize")).ok, true);
            assert.equal((await renderer.user.idle()).ok, true);
            assert.match(renderer.screen.captureText(), /draft survives presentation resize/u);

            await activateByKeyboard("Profiles");
            renderer.screen.getByRole("textbox", { name: "New profile name" });
            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "Approvals" }),
                )
              ).ok,
              true,
            );
            assert.equal((await renderer.user.idle()).ok, true);
            assert.match(renderer.screen.captureText(), /No pending file approval/u);
            await activateByKeyboard("Session");
            assert.match(renderer.screen.captureText(), /draft survives presentation resize/u);
            visualEvidence.push(`--- compact session with draft ---\n${assertControls(40, 24)}`);

            assert.equal((await renderer.user.resize({ columns: 100, rows: 32 })).ok, true);
            assert.equal((await renderer.user.idle()).ok, true);
            assert.match(renderer.screen.captureText(), /draft survives presentation resize/u);
            visualEvidence.push(`--- wide session with draft ---\n${assertControls(100, 32)}`);

            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "send" }),
                )
              ).ok,
              true,
            );
            await provider.firstRequestStarted;
            assert.equal((await renderer.user.idle()).ok, true);
            assert.equal(provider.requests(), 1);
            visualEvidence.push(`--- wide active session ---\n${assertControls(100, 32)}`);
            await focusStop();

            const approvalReady = waitForApproval("read");
            provider.releaseFirstResponse();
            await approvalReady;
            assert.equal(workspace.getPendingApproval()?.operation, "read");
            const editReady = waitForApproval("edit");
            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", {
                    name: "Allow Once — this operation only",
                  }),
                )
              ).ok,
              true,
            );
            await editReady;
            assert.equal(workspace.getPendingApproval()?.operation, "edit");
            assert.equal((await renderer.user.idle()).ok, true);
            assert.match(renderer.screen.captureText(), /SyPi file approval/u);
            assert.match(renderer.screen.captureText(), /Requested replacement/u);
            const captureApproval = (columns: number, rows: number): string => {
              const approvalActions = ["Allow Once — this operation only", "Deny"] as const;
              const actions = Object.fromEntries(
                approvalActions.map((name) => {
                  const visual = buttonVisual(renderer, name);
                  const { column, row, width, height } = visual.bounds;
                  assert.ok(width > 0 && height > 0);
                  assert.ok(column >= 0 && row >= 0);
                  assert.ok(column + width <= columns && row + height <= rows);
                  return [name, visual];
                }),
              );
              const capture = renderer.screen.captureText();
              assert.match(capture, /Allow Once/u);
              assert.match(capture, /Deny/u);
              return JSON.stringify({ viewport: `${columns}x${rows}`, text: capture, actions });
            };
            visualEvidence.push(`--- wide pending approval ---\n${assertControls(100, 32)}`);
            visualEvidence.push(`--- wide approval actions ---\n${captureApproval(100, 32)}`);
            await focusButton("Allow Once — this operation only");

            assert.equal((await renderer.user.resize({ columns: 40, rows: 24 })).ok, true);
            assert.equal((await renderer.user.idle()).ok, true);
            const compactApprove = renderer.screen.getByRole("button", {
              name: "Allow Once — this operation only",
            });
            assert.ok(compactApprove.nodeId);
            assert.equal(renderer.screen.queryFocused(), compactApprove.nodeId);
            if (process.env["SYPI_CAPTURE_MINIMAL"] === "1") {
              const details = renderer.screen.queryByRole("region", { name: "approval details" });
              const compactDetailsNodeId = details?.nodeId;
              const placement = compactDetailsNodeId
                ? approvalDetailsPlacement(compactDetailsNodeId)
                : undefined;
              const actions = ["Allow Once — this operation only", "Deny"].map((name) => {
                const action = renderer.screen.queryByRole("button", { name });
                return {
                  name,
                  nodeId: action?.nodeId ?? null,
                  bounds: action?.node?.bounds ?? null,
                  disabled: action?.node?.state.disabled ?? null,
                  renderedText: action?.text ?? null,
                };
              });
              process.stdout.write(
                `${JSON.stringify({
                  viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
                  focusedNodeId: renderer.screen.queryFocused(),
                  details: {
                    nodeId: compactDetailsNodeId ?? null,
                    bounds: details?.node?.bounds ?? null,
                    placement: placement
                      ? {
                          contentRect: placement.contentRect,
                          scrollExtent: placement.scrollExtent,
                          scrollOffset: placement.scrollOffset,
                        }
                      : null,
                  },
                  actions,
                  text: renderer.screen.captureText(),
                })}\n`,
              );
            }
            const focusedDetailsNodeId = await focusApprovalDetails();
            let placement = approvalDetailsPlacement(focusedDetailsNodeId);
            const maximumScroll = Math.max(
              0,
              placement.scrollExtent.height - placement.contentRect.height,
            );
            assert.ok(placement.scrollOffset.rows <= maximumScroll);
            assert.ok(maximumScroll <= 64, "compact approval detail scan must remain bounded");
            for (
              let attempts = 0;
              placement.scrollOffset.rows > 0 && attempts < maximumScroll;
              attempts++
            ) {
              const before = placement.scrollOffset.rows;
              const up = await renderer.user.keyboard({ key: "ArrowUp" });
              if (!up.ok) throw new Error(`${up.error.code}: ${up.error.received.join(", ")}`);
              assert.equal(up.value.command?.commandId, "approval.scroll");
              assert.equal(
                up.value.command?.targetId === undefined || up.value.command?.targetId === null
                  ? null
                  : String(up.value.command.targetId),
                focusedDetailsNodeId,
              );
              const beforeIdle = {
                focus: renderer.screen.queryFocused(),
                applied: placement,
                renderMeasurement: renderEvidence.current,
              };
              assert.equal((await renderer.user.idle()).ok, true);
              placement = approvalDetailsPlacement(focusedDetailsNodeId);
              if (attempts === 0 && process.env["SYPI_CAPTURE_MINIMAL"] === "1") {
                const approval = workspace.getPendingApproval();
                const requiredFields = approval
                  ? {
                      file: `File: ${approval.resourcePath}`,
                      workspacePath: `Workspace path: ${approval.path}`,
                      profile: `Profile: ${approval.execution.profileId}`,
                      run: `Run: ${approval.execution.runId}`,
                      generation: `Generation: ${approval.execution.generation}`,
                      revision: `Current file revision: ${approval.expectedRevision}`,
                      digest: `Replacement digest: ${approval.replacementDigest}`,
                    }
                  : null;
                const measuredCommit = renderEvidence.current?.measurement?.commitViewport ?? null;
                process.stdout.write(
                  `${JSON.stringify({
                    firstCompactArrow: {
                      input: {
                        route: up.value.route,
                        commandId: up.value.command?.commandId ?? null,
                        key: up.value.command?.key ?? null,
                        targetId:
                          up.value.command?.targetId === undefined ||
                          up.value.command.targetId === null
                            ? null
                            : String(up.value.command.targetId),
                      },
                      before: {
                        focus: beforeIdle.focus,
                        applied: {
                          contentRect: beforeIdle.applied.contentRect,
                          scrollExtent: beforeIdle.applied.scrollExtent,
                          scrollOffset: beforeIdle.applied.scrollOffset,
                        },
                        renderMeasurement: beforeIdle.renderMeasurement,
                      },
                      after: {
                        focus: renderer.screen.queryFocused(),
                        applied: {
                          contentRect: placement.contentRect,
                          scrollExtent: placement.scrollExtent,
                          scrollOffset: placement.scrollOffset,
                        },
                        renderMeasurement: renderEvidence.current,
                      },
                      viewportComparison: {
                        outer: { columns: 40, rows: 24 },
                        child: { columns: 40, rows: 19 },
                        measuredCommit,
                        matchesOuter: measuredCommit?.columns === 40 && measuredCommit.rows === 24,
                        matchesChild: measuredCommit?.columns === 40 && measuredCommit.rows === 19,
                      },
                      approvalFields: approval
                        ? {
                            resourcePath: approval.resourcePath,
                            path: approval.path,
                            replacementLength: approval.replacement.length,
                            renderedWidths: Object.fromEntries(
                              Object.entries(requiredFields ?? {}).map(([name, value]) => [
                                name,
                                value.length,
                              ]),
                            ),
                          }
                        : null,
                      visibleFrame: renderer.screen.captureText(),
                    },
                  })}\n`,
                );
              }
              assert.ok(
                placement.scrollOffset.rows < before,
                "ArrowUp must move approval details toward the disclosure header",
              );
            }
            assert.equal(placement.scrollOffset.rows, 0);
            assert.match(renderer.screen.captureText(), /SyPi file approval/u);
            visualEvidence.push(
              `--- compact approval disclosure at top ---${JSON.stringify({
                scrollOffset: placement.scrollOffset,
                contentRect: placement.contentRect,
                scrollExtent: placement.scrollExtent,
                text: renderer.screen.captureText(),
              })}`,
            );
            for (
              let attempts = 0;
              !renderer.screen.captureText().includes("allowed/notes.txt") &&
              placement.scrollOffset.rows < maximumScroll &&
              attempts < maximumScroll;
              attempts++
            ) {
              const before: number = placement.scrollOffset.rows;
              const down = await renderer.user.keyboard({ key: "ArrowDown" });
              if (!down.ok)
                throw new Error(`${down.error.code}: ${down.error.received.join(", ")}`);
              assert.equal(down.value.command?.commandId, "approval.scroll");
              assert.equal(
                down.value.command?.targetId === undefined || down.value.command?.targetId === null
                  ? null
                  : String(down.value.command.targetId),
                focusedDetailsNodeId,
              );
              assert.equal((await renderer.user.idle()).ok, true);
              placement = approvalDetailsPlacement(focusedDetailsNodeId);
              assert.ok(placement.scrollOffset.rows > before);
              assert.ok(placement.scrollOffset.rows > 0);
              assert.ok(placement.scrollOffset.rows <= maximumScroll);
            }
            assert.ok(renderer.screen.captureText().includes("allowed/notes.txt"));
            visualEvidence.push(
              `--- compact pending approval controls ---\n${assertControls(40, 24)}`,
            );
            await focusStop();
            visualEvidence.push(`--- compact pending approval ---\n${assertControls(40, 24)}`);
            visualEvidence.push(`--- compact approval actions ---\n${captureApproval(40, 24)}`);
            await focusButton("Deny");
          } finally {
            provider.releaseFirstResponse();
            assert.equal(renderer.dispose().ok, true);
          }
        },
      });
      if (process.env["SYPI_CAPTURE_MINIMAL"] === "1")
        process.stdout.write(`${visualEvidence.join("\n")}\n`);
    } finally {
      provider.releaseFirstResponse();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
