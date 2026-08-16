import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MotionLevel } from "../../src/core/tui/motion.ts";
import {
  artifactMatrix,
  assertViewport,
  bootArtifacts,
  clickOnce,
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

describe("responsive TUI real artifact motion and timing", { timeout: 180_000 }, () => {
  it.each(["full", "reduced", "none"] as const)(
    "renders a usable real artifact at %s motion with NO_COLOR",
    async (motion: MotionLevel) => {
      for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
        await withRuntime(
          artifact,
          { columns: 80, rows: 24 },
          "complete",
          fixture.mock,
          async (terminal) => {
            await waitForText(terminal, "enter send", `${artifact.kind} ${motion} composer`);
            assertViewport(terminal, 80);
            expect(terminal.screen().toLowerCase()).toContain("enter send");
          },
          { motion, noColor: true },
        );
      }
    },
  );

  it("accepts a single settled pointer click in each real artifact", async () => {
    for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
      await withRuntime(
        artifact,
        { columns: 80, rows: 24 },
        "complete",
        fixture.mock,
        async (terminal) => {
          await waitForText(terminal, "enter send", `${artifact.kind} pointer composer`);
          await openSettingsPalette(terminal, `${artifact.kind} pointer palette`);
          await stabilizeFrame(terminal, `${artifact.kind} pointer palette`);
          await clickOnce(
            terminal,
            () => selectedCommandCell(terminal, "settings"),
            "profiles",
            `${artifact.kind} single pointer click`,
          );
          assertViewport(terminal, 80);
          expect(terminal.screen().toLowerCase()).toContain("profiles");
        },
      );
    }
  });

  it("keeps the active stop footer visible before a narrow streaming response settles", async () => {
    for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
      await withRuntime(
        artifact,
        { columns: 20, rows: 8 },
        "complete",
        fixture.mock,
        async (terminal) => {
          await waitForText(terminal, "enter send", `${artifact.kind} stream composer`);
          terminal.run("streaming proof");
          await waitForText(terminal, "trace-42", `${artifact.kind} settled stream response`);
          assertViewport(terminal, 20);
          const bytes = terminal.bytes().toLowerCase();
          const activeIndex = ["working", "thinking", "receiving"]
            .map((label) => bytes.indexOf(label))
            .filter((index) => index >= 0)
            .toSorted((left, right) => left - right)[0];
          expect(activeIndex).toBeDefined();
          expect(activeIndex ?? Number.POSITIVE_INFINITY).toBeLessThan(
            bytes.lastIndexOf("trace-42"),
          );
          expect(terminal.screen().toLowerCase()).toContain("trace-42");
        },
        { motion: "reduced", noColor: false },
      );
    }
  });

  it("tracks live PTY rows after a resize", async () => {
    for (const artifact of artifactMatrix(fixture.npmArtifact, fixture.binaryArtifact)) {
      await withRuntime(
        artifact,
        { columns: 80, rows: 24 },
        "complete",
        fixture.mock,
        async (terminal) => {
          await waitForText(terminal, "enter send", `${artifact.kind} resize composer`);
          terminal.resize(80, 10);
          await waitForText(terminal, "enter send", `${artifact.kind} short resize`);
          expect(terminal.viewport()).toHaveLength(10);
          terminal.resize(80, 24);
          await waitForText(terminal, "enter send", `${artifact.kind} tall resize`);
          expect(terminal.viewport()).toHaveLength(24);
        },
      );
    }
  });
});
