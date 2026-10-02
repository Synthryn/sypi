import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "@sytui/testing";
import { parsePrivateNativeArguments, runPrivateNativeApplication } from "../main.tsx";
import type { PresentationMode } from "./select.ts";
import { createPrivateProviderFixture } from "../../../../tests/fixtures/private-provider.ts";

function buttonVisual(renderer: ReturnType<typeof testRender>, name: string) {
  const match = renderer.screen.getByRole("button", { name });
  const bounds = match.node?.bounds;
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
      return JSON.stringify({
        foreground: style.foreground,
        background: style.background,
        attributes: style.attributes,
      });
    })
    .toSorted();
  assert.notEqual(styles.length, 0);
  return { bounds, styles };
}

void test(
  "presentation selection starts one shared native client",
  { timeout: 15_000 },
  async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-presentation-selection-"));
    const invalidStateDirectory = join(temporary, "invalid-state");
    const invalidWorkspaceDirectory = join(temporary, "invalid-workspace");
    mkdirSync(invalidStateDirectory, { mode: 0o700 });
    mkdirSync(invalidWorkspaceDirectory, { mode: 0o700 });
    const invalidProvider = createPrivateProviderFixture();
    const invalidPresentation: string = "compact";
    let invalidUiStarts = 0;
    const invalidArguments = [
      "--state-directory",
      invalidStateDirectory,
      "--workspace",
      invalidWorkspaceDirectory,
    ];

    try {
      assert.equal(parsePrivateNativeArguments(invalidArguments).presentation, "full");
      assert.equal(
        parsePrivateNativeArguments([...invalidArguments, "--ui", "full"]).presentation,
        "full",
      );
      assert.equal(
        parsePrivateNativeArguments([...invalidArguments, "--ui", "minimal"]).presentation,
        "minimal",
      );
      assert.throws(
        () => parsePrivateNativeArguments([...invalidArguments, "--ui"]),
        /requires exactly one value/u,
      );
      assert.throws(
        () => parsePrivateNativeArguments([...invalidArguments, "--ui", "compact"]),
        /full or minimal/u,
      );
      assert.throws(
        () => parsePrivateNativeArguments([...invalidArguments, "--ui", "full", "--ui", "full"]),
        /only once/u,
      );
      assert.throws(
        () => parsePrivateNativeArguments([...invalidArguments, "--ui", "full", "--ui", "minimal"]),
        /only once/u,
      );
      await assert.rejects(
        runPrivateNativeApplication({
          stateDirectory: invalidStateDirectory,
          workspaceDirectory: invalidWorkspaceDirectory,
          provider: invalidProvider,
          presentation: invalidPresentation as PresentationMode,
          runUi: async () => {
            invalidUiStarts++;
          },
        }),
        /unsupported SyPi presentation/u,
      );
      assert.equal(invalidUiStarts, 0);
      assert.deepEqual(readdirSync(invalidStateDirectory), []);
      assert.equal(invalidProvider.requests(), 0);

      async function renderMode(
        name: "full" | "minimal",
        presentationArguments: readonly string[],
      ): Promise<{
        readonly composerBounds: unknown;
        readonly profiles: ReturnType<typeof buttonVisual>;
      }> {
        const stateDirectory = join(temporary, `${name}-state`);
        const workspaceDirectory = join(temporary, `${name}-workspace`);
        mkdirSync(stateDirectory, { mode: 0o700 });
        mkdirSync(workspaceDirectory, { mode: 0o700 });
        const parsed = parsePrivateNativeArguments([
          "--state-directory",
          stateDirectory,
          "--workspace",
          workspaceDirectory,
          ...presentationArguments,
        ]);
        assert.equal(parsed.fixtureProvider, false);
        if ("socketPath" in parsed.runtime) throw new Error("expected owned runtime arguments");
        const provider = createPrivateProviderFixture();
        let uiStarts = 0;
        let result:
          | {
              readonly composerBounds: unknown;
              readonly profiles: ReturnType<typeof buttonVisual>;
            }
          | undefined;

        await runPrivateNativeApplication({
          stateDirectory: parsed.runtime.stateDirectory,
          workspaceDirectory: parsed.runtime.workspaceDirectory,
          provider,
          presentation: parsed.presentation,
          runUi: async (workspace) => {
            uiStarts++;
            const renderer = testRender(workspace.source, {
              viewport: { columns: 100, rows: 42 },
              actions: workspace.actions,
            });
            try {
              assert.equal(renderer.native.acknowledgement.accepted, true);
              assert.equal(renderer.native.applied.columns, 100);
              assert.equal(renderer.native.applied.rows, 42);
              renderer.screen.getByRole("button", { name: "Session" });
              assert.equal(
                renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
                true,
              );
              const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
              const composerBounds = composer.node?.bounds;
              assert.ok(composerBounds);
              const profiles = buttonVisual(renderer, "Profiles");
              const initial = {
                composerBounds,
                profiles,
              };

              assert.equal(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Profiles" }),
                  )
                ).ok,
                true,
              );
              assert.equal((await renderer.user.idle()).ok, true);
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

              assert.equal(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Session" }),
                  )
                ).ok,
                true,
              );
              assert.equal((await renderer.user.idle()).ok, true);
              renderer.screen.getByRole("textbox", { name: "Message input" });
              assert.deepEqual(
                [
                  "workspace.session",
                  "workspace.profiles",
                  "workspace.approvals",
                  "workspace.stop",
                  "message.submit",
                  "approval.approve",
                  "approval.deny",
                ].map((id) => typeof workspace.actions[id]),
                [
                  "function",
                  "function",
                  "function",
                  "function",
                  "function",
                  "function",
                  "function",
                ],
              );
              result = initial;
            } finally {
              assert.equal(renderer.dispose().ok, true);
            }
          },
        });
        assert.equal(uiStarts, 1);
        assert.equal(provider.requests(), 0);
        assert.ok(result);
        return result;
      }

      const full = await renderMode("full", []);
      const minimal = await renderMode("minimal", ["--ui", "minimal"]);
      assert.deepEqual(minimal.composerBounds, full.composerBounds);
      assert.deepEqual(minimal.profiles.bounds, full.profiles.bounds);
      assert.notDeepEqual(minimal.profiles.styles, full.profiles.styles);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
