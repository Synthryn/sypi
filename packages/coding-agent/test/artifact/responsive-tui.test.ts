import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  artifactMatrix,
  assertViewport,
  bootArtifacts,
  clickUntil,
  openSettingsPalette,
  PROFILE_BOARD_WAIT_MS,
  renderedCell,
  selectedCommandCell,
  settleBoard,
  stabilizeFrame,
  VIEWPORTS,
  waitForText,
  withRuntime,
  type ArtifactFixture,
} from "./responsive-tui-harness.ts";

let fixture: ArtifactFixture;

beforeAll(async () => {
  fixture = await bootArtifacts();
});

afterAll(async () => {
  await fixture?.close();
});

describe("responsive TUI real artifact parity", { timeout: 180_000 }, () => {
  it.each(VIEWPORTS)(
    "opens the profile board through Settings pointer regions in real artifacts at $columns columns",
    async (viewport) => {
      const wide = viewport.columns >= 80;
      // The Profiles category pane renders the profile workspace directly, so
      // the workspace hints and board titles anchor each step (width-aware:
      // hints and titles truncate at 20 columns).
      const pickerHint = "enter or click open";
      const editorHint = "profile ·";
      // The source and compiled artifact use equivalent settings-footer copy;
      // the narrow board title remains the stable return anchor.
      for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
        await withRuntime(artifact, viewport, "complete", fixture.mock, async (terminal) => {
          await waitForText(terminal, "input active", `${artifact.kind} profile route composer`);
          await openSettingsPalette(terminal, `${artifact.kind} profile route palette`);
          await stabilizeFrame(terminal, `${artifact.kind} profile route palette`);
          await clickUntil(
            terminal,
            () => selectedCommandCell(terminal, "settings"),
            "profiles",
            `${artifact.kind} profile route board`,
          );
          // The board header and the active category both read "Profiles"; the
          // board title truncates to the categories breadcrumb at 20 columns,
          // so the case-insensitive match is the stable anchor at every width.
          expect(terminal.screen().toLowerCase()).toContain("profiles");
          // The Profiles category is active by default; selecting it moves focus
          // into the settings pane at every viewport. Wait for the settings hint
          // so the re-render has settled before locating the profile row.
          await stabilizeFrame(terminal, `${artifact.kind} profile route category`);
          await clickUntil(
            terminal,
            () => renderedCell(terminal, "→ profiles"),
            "tab/← categories",
            `${artifact.kind} profile route pane`,
            PROFILE_BOARD_WAIT_MS,
          );
          await settleBoard(terminal, `${artifact.kind} profile route pane`);
          // The active profile row opens the profile editor through its
          // pointer region; the picker hint confirms the pane is focused.
          await waitForText(
            terminal,
            pickerHint,
            `${artifact.kind} profile route workspace`,
            PROFILE_BOARD_WAIT_MS,
          );
          await settleBoard(terminal, `${artifact.kind} profile route workspace`);
          // The picker lists profiles alphabetically; at 20 columns the narrow
          // board shows only the first row (cautious), so the pointer target is
          // that visible profile instead of the below-the-fold active one.
          await clickUntil(
            terminal,
            () =>
              wide ? renderedCell(terminal, "→ personal") : renderedCell(terminal, "cautious"),
            editorHint,
            `${artifact.kind} profile route editor`,
            PROFILE_BOARD_WAIT_MS,
          );
          assertViewport(terminal, viewport.columns);
          await settleBoard(terminal, `${artifact.kind} profile route editor`);
          terminal.press("escape");
          await waitForText(
            terminal,
            pickerHint,
            `${artifact.kind} profile route picker return`,
            PROFILE_BOARD_WAIT_MS,
          );
          await settleBoard(terminal, `${artifact.kind} profile route picker return`);
          terminal.press("escape");
          if (wide) {
            await terminal.waitFor(
              (screen) => {
                const footer = screen.toLowerCase();
                return (
                  footer.includes("enter/click/→ open") || footer.includes("enter/→ open category")
                );
              },
              {
                timeoutMs: PROFILE_BOARD_WAIT_MS,
                message: `${artifact.kind} profile route return`,
              },
            );
          } else {
            await waitForText(
              terminal,
              "settings · categorie",
              `${artifact.kind} profile route return`,
              PROFILE_BOARD_WAIT_MS,
            );
          }
          await settleBoard(terminal, `${artifact.kind} profile route return`);
          terminal.press("escape");
          await waitForText(terminal, "input active", `${artifact.kind} profile route restore`);
          assertViewport(terminal, viewport.columns);
        });
      }
    },
  );

  it.skipIf(process.env.SYPI_RELEASE_SMOKE !== "1")(
    "requires a host binary when release artifact parity is requested",
    () => {
      expect(fixture.binaryArtifact).toBeDefined();
    },
  );
});
