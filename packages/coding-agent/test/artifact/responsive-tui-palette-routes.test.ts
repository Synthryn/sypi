import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  artifactMatrix,
  assertPaletteAboveComposer,
  assertViewport,
  bootArtifacts,
  clickUntil,
  openSettingsPalette,
  selectedCommandCell,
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

describe(
  "responsive TUI real artifact parity: palette and settings routes",
  { timeout: 180_000 },
  () => {
    it.each(VIEWPORTS)(
      "drives current home, command palette, settings board, and local Escape at $columns columns",
      async (viewport) => {
        const paletteHint = viewport.columns <= 20 ? "enter/esc" : "choose";
        for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
          await withRuntime(artifact, viewport, "complete", fixture.mock, async (terminal) => {
            await waitForText(terminal, "enter send", `${artifact.kind} composer`);
            await waitForText(terminal, "Ask anything", `${artifact.kind} home surface`);
            await openSettingsPalette(terminal, `${artifact.kind} slash palette`);
            await waitForText(terminal, paletteHint, `${artifact.kind} slash palette legend`);
            const currentPaletteAffordance =
              viewport.columns <= 20 ||
              artifact.kind === "compiled-binary" ||
              terminal.screen().toLowerCase().includes("tab/click choose");
            expect(currentPaletteAffordance).toBe(true);
            assertPaletteAboveComposer(terminal, `${artifact.kind} slash palette`);
            assertViewport(terminal, viewport.columns);
            await stabilizeFrame(terminal, `${artifact.kind} pointer-selected palette`);
            await clickUntil(
              terminal,
              () => selectedCommandCell(terminal, "settings"),
              "profiles",
              `${artifact.kind} pointer-selected settings board`,
            );
            terminal.press("escape");
            await waitForText(terminal, "Ask anything", `${artifact.kind} settings cancel`);
            await openSettingsPalette(terminal, `${artifact.kind} reopened slash palette`);
            await waitForText(terminal, paletteHint, `${artifact.kind} reopened slash palette`);
            terminal.press("escape");
            await waitForText(terminal, "enter send", `${artifact.kind} palette cancel`);
            terminal.press("escape");
            terminal.press("escape");
            await waitForText(terminal, "enter send", `${artifact.kind} escape remains local`);
            expect(terminal.screen().toLowerCase()).not.toContain("no entries in session");
            assertViewport(terminal, viewport.columns);
          });
        }
      },
    );

    it.each(VIEWPORTS)(
      "keeps keyboard and pointer Settings routes equivalent in real artifacts at $columns columns",
      async (viewport) => {
        for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
          await withRuntime(artifact, viewport, "complete", fixture.mock, async (terminal) => {
            await waitForText(
              terminal,
              "enter send",
              `${artifact.kind} settings keyboard composer`,
            );
            await openSettingsPalette(terminal, `${artifact.kind} settings keyboard palette`);
            terminal.press("tab");
            terminal.press("enter");
            await waitForText(terminal, "profiles", `${artifact.kind} settings keyboard workspace`);
            expect(terminal.screen().toLowerCase()).toContain("profiles");
            assertViewport(terminal, viewport.columns);
            terminal.press("escape");
            await waitForText(
              terminal,
              "Ask anything",
              `${artifact.kind} settings keyboard cancel`,
            );

            await openSettingsPalette(terminal, `${artifact.kind} settings pointer palette`);
            await stabilizeFrame(terminal, `${artifact.kind} settings pointer palette`);
            await clickUntil(
              terminal,
              () => selectedCommandCell(terminal, "settings"),
              "profiles",
              `${artifact.kind} settings pointer workspace`,
            );
            assertViewport(terminal, viewport.columns);
            terminal.press("escape");
            await waitForText(terminal, "Ask anything", `${artifact.kind} settings pointer cancel`);
          });
        }
      },
    );

    it("drops a Settings palette press when a real PTY resize replaces its frame", async () => {
      for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
        await withRuntime(
          artifact,
          { columns: 80, rows: 24 },
          "complete",
          fixture.mock,
          async (terminal) => {
            await waitForText(terminal, "enter send", `${artifact.kind} resize composer`);
            await openSettingsPalette(terminal, `${artifact.kind} resize palette`);
            await stabilizeFrame(terminal, `${artifact.kind} resize palette`);
            const cell = await selectedCommandCell(terminal, "settings");

            terminal.mouse(cell.column, cell.row);
            terminal.resize(81, 24);
            await stabilizeFrame(terminal, `${artifact.kind} resized palette`);
            terminal.mouse(cell.column, cell.row, { release: true });

            await waitForText(
              terminal,
              "→ settings",
              `${artifact.kind} resize click remains armed`,
            );
            expect(terminal.screen().toLowerCase()).not.toContain("profiles");
            assertViewport(terminal, 81);
          },
        );
      }
    });
  },
);
