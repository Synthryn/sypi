import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  artifactMatrix,
  assertViewport,
  bootArtifacts,
  clickUntil,
  openSettingsPalette,
  PROFILE_BOARD_WAIT_MS,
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
      const narrow = viewport.columns <= 20;
      const threePane = viewport.columns >= 120;
      // The source and compiled artifact use equivalent settings-footer copy;
      // the narrow board title remains the stable return anchor.
      for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
        await withRuntime(artifact, viewport, "complete", fixture.mock, async (terminal) => {
          await waitForText(terminal, "enter send", `${artifact.kind} profile route composer`);
          await openSettingsPalette(terminal, `${artifact.kind} profile route palette`);
          await stabilizeFrame(terminal, `${artifact.kind} profile route palette`);
          await clickUntil(
            terminal,
            () => selectedCommandCell(terminal, "settings"),
            "profiles",
            `${artifact.kind} profile route board`,
          );
          await settleBoard(terminal, `${artifact.kind} profile route category`);
          terminal.press("enter");
          expect(terminal.screen().toLowerCase()).toContain("profiles");
          if (narrow) {
            await waitForText(
              terminal,
              "profiles: widen",
              `${artifact.kind} profile route narrow notice`,
            );
            terminal.press("escape");
            await waitForText(
              terminal,
              "settings · categori",
              `${artifact.kind} profile route category return`,
            );
            terminal.press("escape");
            await waitForText(terminal, "enter send", `${artifact.kind} profile route restore`);
            return;
          }
          await waitForText(
            terminal,
            "enter/click use",
            `${artifact.kind} profile route workspace`,
          );
          await settleBoard(terminal, `${artifact.kind} profile route workspace`);
          terminal.type("e");
          await waitForText(
            terminal,
            "profile ·",
            `${artifact.kind} profile route editor`,
            PROFILE_BOARD_WAIT_MS,
          );
          assertViewport(terminal, viewport.columns);
          await settleBoard(terminal, `${artifact.kind} profile route editor`);
          terminal.press("escape");
          await waitForText(
            terminal,
            "enter/click use",
            `${artifact.kind} profile route picker return`,
          );
          await settleBoard(terminal, `${artifact.kind} profile route picker return`);
          terminal.press("escape");
          if (threePane) {
            await terminal.waitFor(
              (screen) => screen.toLowerCase().includes("enter/click/→ open"),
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
            );
          }
          await settleBoard(terminal, `${artifact.kind} profile route return`);
          terminal.press("escape");
          await waitForText(terminal, "enter send", `${artifact.kind} profile route restore`);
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
