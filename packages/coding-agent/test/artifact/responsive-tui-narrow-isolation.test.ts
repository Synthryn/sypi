import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  artifactMatrix,
  assertViewport,
  bootArtifacts,
  clickUntil,
  openSettingsPalette,
  selectedCommandCell,
  stabilizeFrame,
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
  "responsive TUI real artifact parity: 20-column pointer fallbacks and isolation",
  { timeout: 180_000 },
  () => {
    it("keeps 20-column Settings palette pointer fallbacks local in real artifacts", async () => {
      const viewport = { columns: 20, rows: 8 } as const;
      for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
        await withRuntime(artifact, viewport, "complete", fixture.mock, async (terminal) => {
          await waitForText(terminal, "input active", `${artifact.kind} pointer fallback composer`);
          await openSettingsPalette(terminal, `${artifact.kind} pointer fallback palette`);
          await stabilizeFrame(terminal, `${artifact.kind} pointer fallback palette`);
          const settingsCell = await selectedCommandCell(terminal, "settings");
          terminal.send(`\x1b[<32;${settingsCell.column};${settingsCell.row}M`);
          terminal.send(`\x1b[<64;${settingsCell.column};${settingsCell.row}M`);
          terminal.send(`\x1b[<4;${settingsCell.column};${settingsCell.row}M`);
          terminal.send(`\x1b[<4;${settingsCell.column};${settingsCell.row}m`);
          await waitForText(
            terminal,
            "→ settings",
            `${artifact.kind} shift-click selection escape`,
          );

          await clickUntil(
            terminal,
            () => selectedCommandCell(terminal, "settings"),
            "profiles",
            `${artifact.kind} pointer fallback settings board`,
          );
          expect(terminal.screen().toLowerCase()).toContain("profiles");
          terminal.resize(80, 24);
          await waitForText(terminal, "profiles", `${artifact.kind} expanded settings board`);
          assertViewport(terminal, 80);
          terminal.resize(20, 8);
          await waitForText(terminal, "profiles", `${artifact.kind} restored settings board`);
          assertViewport(terminal, 20);
          terminal.press("escape");
          await waitForText(terminal, "input active", `${artifact.kind} pointer fallback cancel`);
        });
      }
    });

    it("keeps palette, picker, abort, and repeated Escape isolated at 20 columns", async () => {
      const viewport = { columns: 20, rows: 8 } as const;
      for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
        const requestCount = fixture.mock.requests.length;
        await withRuntime(artifact, viewport, "complete", fixture.mock, async (terminal) => {
          await waitForText(terminal, "input active", `${artifact.kind} cancellation composer`);
          await openSettingsPalette(terminal, `${artifact.kind} palette open`);
          terminal.press("escape");
          await waitForText(terminal, "input active", `${artifact.kind} palette cancel`);

          await openSettingsPalette(terminal, `${artifact.kind} picker palette`);
          await stabilizeFrame(terminal, `${artifact.kind} picker palette`);
          await clickUntil(
            terminal,
            () => selectedCommandCell(terminal, "settings"),
            "profiles",
            `${artifact.kind} picker open`,
          );
          terminal.press("escape");
          // The settings board hides the home surface; its return is the only
          // proof the board closed before the abort run types into the composer.
          await waitForText(terminal, "type a request", `${artifact.kind} picker cancel`);

          terminal.run("abort proof");
          await waitForText(terminal, "working", `${artifact.kind} live operation`);
          // agent_start (which renders the working footer) precedes the first
          // transport POST, so an abort right after "working" can cancel a
          // request that never left the process and prove nothing. Settle on
          // the mock having recorded the request: the mock holds its first
          // text delta for 650ms, so the stream is still live here and the
          // escape below aborts a real in-flight request.
          await vi.waitFor(
            () => {
              expect(fixture.mock.requests.length).toBeGreaterThan(requestCount);
            },
            { timeout: 25_000, interval: 50 },
          );
          terminal.press("escape");
          await waitForText(terminal, "input active", `${artifact.kind} live abort`);

          terminal.press("escape");
          terminal.press("escape");
          await waitForText(
            terminal,
            "input active",
            `${artifact.kind} repeated escape remains local`,
          );
          expect(terminal.screen().toLowerCase()).not.toContain("no entries in session");
          assertViewport(terminal, viewport.columns);
        });
        expect(fixture.mock.requests.length).toBeGreaterThan(requestCount);
      }
    });
  },
);
