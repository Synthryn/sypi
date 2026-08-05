import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  artifactMatrix,
  assertViewport,
  bootArtifacts,
  repairPrompt,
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

describe("responsive TUI real artifact parity: repair and streaming", { timeout: 180_000 }, () => {
  it.each(VIEWPORTS)(
    "shows actionable receipt repair in real artifacts at $columns columns",
    async (viewport) => {
      for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
        await withRuntime(artifact, viewport, "repair", fixture.mock, async (terminal) => {
          await waitForText(
            terminal,
            repairPrompt(viewport.columns),
            `${artifact.kind} receipt repair`,
          );
          expect(terminal.screen()).toContain(repairPrompt(viewport.columns));
          assertViewport(terminal, viewport.columns);
          terminal.press("enter");
          await terminal.waitFor(() => terminal.hasExited, {
            timeoutMs: 25_000,
            message: `${artifact.kind} receipt repair exit`,
          });
        });
      }
    },
  );

  it.each(VIEWPORTS)(
    "renders streamed transcript and active footer in real artifacts at $columns columns",
    async (viewport) => {
      for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
        const requestCount = fixture.mock.requests.length;
        await withRuntime(artifact, viewport, "complete", fixture.mock, async (terminal) => {
          await waitForText(terminal, "input active", `${artifact.kind} streaming composer`);
          terminal.run("stream proof");
          await waitForText(terminal, "working", `${artifact.kind} active footer`);
          // The composer legend is the running-turn legend now that the
          // inherited second statusline is gone (T-1122): it swaps to the
          // steer/follow-up keys for the whole turn and survives truncation at
          // every viewport, so it is what proves the UI tracks the active turn.
          await waitForText(terminal, "enter steer", `${artifact.kind} running-turn legend`);
          assertViewport(terminal, viewport.columns);
          await waitForText(terminal, "trace-42", `${artifact.kind} streamed transcript`);
          assertViewport(terminal, viewport.columns);
          expect(terminal.bytes()).toContain("trace-42");
        });
        expect(fixture.mock.requests.length).toBeGreaterThan(requestCount);
      }
    },
  );
});
