import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "@sytui/testing";
import { runPrivateNativeApplication } from "../main.tsx";
import { createPrivateProviderFixture } from "../../../../tests/fixtures/private-provider.ts";

const controls = ["Session", "Profiles", "Approvals", "Stop"] as const;

function captureControls(renderer: ReturnType<typeof testRender>, columns: number, rows: number) {
  return controls.map((name) => {
    const button = renderer.screen.getByRole("button", { name });
    const bounds = button.node?.bounds;
    assert.ok(bounds, `${name} has no visible bounds`);
    assert.ok(bounds.width > 0 && bounds.height > 0, `${name} has empty bounds`);
    assert.ok(bounds.column >= 0 && bounds.row >= 0, `${name} begins outside the viewport`);
    assert.ok(bounds.column + bounds.width <= columns, `${name} is clipped horizontally`);
    assert.ok(bounds.row + bounds.height <= rows, `${name} is clipped vertically`);

    const styles = new Set(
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
    assert.notEqual(styles.size, 0, `${name} has no rendered style`);
    return {
      name,
      bounds,
      disabled: button.node?.state.disabled,
      styles: [...styles]
        .map((id) => {
          const style = renderer.frame.styles.find((candidate) => candidate.id === id);
          assert.ok(style);
          return JSON.stringify({
            foreground: style.foreground,
            background: style.background,
            attributes: style.attributes,
          });
        })
        .toSorted(),
    };
  });
}

void test(
  "full presentation preserves responsive shared controls",
  { timeout: 15_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-full-presentation-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });

    const provider = createPrivateProviderFixture();
    let uiStarts = 0;
    const captures: {
      name: string;
      viewport: { columns: number; rows: number };
      text: string;
      controls: ReturnType<typeof captureControls>;
      focused: boolean;
    }[] = [];

    try {
      await runPrivateNativeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
        presentation: "full",
        runUi: async (workspace) => {
          uiStarts++;
          const renderer = testRender(workspace.source, {
            viewport: { columns: 40, rows: 24 },
            actions: workspace.actions,
          });
          let action = "render compact session";
          try {
            assert.equal(renderer.native.acknowledgement.accepted, true);
            assert.equal(renderer.native.applied.columns, 40);
            assert.equal(renderer.native.applied.rows, 24);
            assert.equal(
              renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
              true,
            );
            renderer.screen.getByRole("textbox", { name: "Message input" });
            captures.push({
              name: "compact session",
              viewport: { columns: 40, rows: 24 },
              text: renderer.screen.captureText(),
              controls: captureControls(renderer, 40, 24),
              focused: renderer.screen.queryFocused() !== null,
            });

            action = "open compact approvals";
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

            action = "open compact profiles";
            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "Profiles" }),
                )
              ).ok,
              true,
            );
            assert.equal((await renderer.user.idle()).ok, true);
            assert.match(renderer.screen.captureText(), /Profile: Default/u);
            captures.push({
              name: "compact profiles",
              viewport: { columns: 40, rows: 24 },
              text: renderer.screen.captureText(),
              controls: captureControls(renderer, 40, 24),
              focused: renderer.screen.queryFocused() !== null,
            });

            action = "return to compact session";
            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "Session" }),
                )
              ).ok,
              true,
            );
            assert.equal((await renderer.user.idle()).ok, true);

            action = "resize the live full presentation to wide";
            assert.equal((await renderer.user.resize({ columns: 100, rows: 32 })).ok, true);
            assert.equal((await renderer.user.idle()).ok, true);
            assert.equal(renderer.native.applied.columns, 100);
            assert.equal(renderer.native.applied.rows, 32);
            assert.match(renderer.screen.captureText(), /SyPi Workspace/u);
            captures.push({
              name: "wide session",
              viewport: { columns: 100, rows: 32 },
              text: renderer.screen.captureText(),
              controls: captureControls(renderer, 100, 32),
              focused: renderer.screen.queryFocused() !== null,
            });

            action = "edit a temporary profile-name draft";
            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "Profiles" }),
                )
              ).ok,
              true,
            );
            assert.equal((await renderer.user.idle()).ok, true);
            const nameInput = renderer.screen.getByRole("textbox", { name: "New profile name" });
            assert.ok(nameInput.node?.bounds);
            assert.equal((await renderer.user.clickTarget(nameInput)).ok, true);
            assert.equal((await renderer.user.text("Studio draft")).ok, true);
            assert.equal((await renderer.user.idle()).ok, true);
            assert.equal(
              renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
              "Studio draft",
            );
            assert.equal(
              renderer.screen.queryFocused(),
              renderer.screen.getByRole("textbox", { name: "New profile name" }).nodeId,
            );

            action = "navigate away and restore the profile draft";
            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "Session" }),
                )
              ).ok,
              true,
            );
            assert.equal((await renderer.user.idle()).ok, true);
            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "Profiles" }),
                )
              ).ok,
              true,
            );
            assert.equal((await renderer.user.idle()).ok, true);
            assert.equal(
              renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
              "Studio draft",
            );
            captures.push({
              name: "wide profile draft",
              viewport: { columns: 100, rows: 32 },
              text: renderer.screen.captureText(),
              controls: captureControls(renderer, 100, 32),
              focused: renderer.screen.queryFocused() !== null,
            });

            action = "resize the focused profile draft back to compact";
            const focusedInput = renderer.screen.getByRole("textbox", { name: "New profile name" });
            assert.equal((await renderer.user.clickTarget(focusedInput)).ok, true);
            assert.equal((await renderer.user.resize({ columns: 40, rows: 24 })).ok, true);
            assert.equal((await renderer.user.idle()).ok, true);
            const compactInput = renderer.screen.getByRole("textbox", { name: "New profile name" });
            assert.equal(compactInput.node?.value, "Studio draft");
            assert.equal(renderer.screen.queryFocused(), compactInput.nodeId);
            captures.push({
              name: "compact profile draft",
              viewport: { columns: 40, rows: 24 },
              text: renderer.screen.captureText(),
              controls: captureControls(renderer, 40, 24),
              focused: renderer.screen.queryFocused() !== null,
            });
          } catch (cause) {
            context.diagnostic(
              JSON.stringify({
                action,
                viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
                frame: renderer.screen.captureText(),
                controls: controls.map((name) => {
                  const button = renderer.screen.queryByRole("button", { name });
                  return {
                    name,
                    bounds: button?.node?.bounds ?? null,
                    disabled: button?.node?.state.disabled ?? null,
                  };
                }),
                focused: renderer.screen.queryFocused() !== null,
              }),
            );
            throw cause;
          } finally {
            assert.equal(renderer.dispose().ok, true);
          }
        },
      });

      assert.equal(uiStarts, 1);
      assert.equal(provider.requests(), 0);
      context.diagnostic(JSON.stringify(captures));
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
