/**
 * commands-ux.spec — transcribed from E2E-TESTING.md Part 1 §1.6 (jardopi-effort:
 * the `/effort` picker + fast-path). A pure-UI board walk: no model call, so it
 * is one of the two most deterministic Part-1 sections.
 *
 *   Do: run `/effort` (bare)          → Expect: an anchored picker of levels the
 *                                        model supports, navigable.
 *   Do: `/effort high`                → Expect: notify `effort: high (saved to
 *                                        profile <name>)`.
 *
 * One reused pi session per file (cold start ~4s); each step is a `waitFor` poll,
 * never a sleep. A failing step dumps final screen + byte log to the artifacts dir.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { TerminalSession } from "./driver.ts";
import { startMockModel, type MockModel } from "./mock-model.ts";
import {
  mockModels,
  seedAgentDir,
  startPiSession,
  stopPiSession,
  writeArtifacts,
  type AgentEnv,
} from "./fixtures.ts";

/** The line carrying the `→` selection marker, or `""` if none is shown. */
function selectedRow(screen: string): string {
  return screen.split("\n").find((line) => line.includes("→")) ?? "";
}

describe("commands UX — /effort picker + fast-path", () => {
  let mock: MockModel;
  let env: AgentEnv;
  let session: TerminalSession;

  beforeAll(async () => {
    mock = await startMockModel();
    env = seedAgentDir({
      extensions: ["jardopi-effort"],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
    session = await startPiSession(env, { model: "mock/mock-model", offline: true });
    await session.waitForText("mock-model", { message: "the session footer" });
  });

  afterEach((ctx) => {
    if (ctx.task.result?.state === "fail") {
      writeArtifacts(`commands-ux-${ctx.task.name}`, session);
    }
  });

  afterAll(async () => {
    await stopPiSession(session);
    await mock.close();
    env.cleanup();
  });

  test("bare /effort opens a navigable level picker", async () => {
    session.run("/effort");
    await session.waitForText("No extended thinking", { message: "the /effort picker" });

    const screen = session.screen();
    // A reasoning model exposes the full level set — proof it is the picker, not
    // a single-row fallback.
    for (const level of ["off", "minimal", "medium", "max"]) {
      expect(screen).toContain(level);
    }

    // Arrow keys move the selection marker.
    const before = selectedRow(screen);
    session.press("down");
    await session.waitFor((s) => selectedRow(s) !== before && selectedRow(s) !== "", {
      message: "the selection to move after ↓",
    });

    // Esc dismisses the picker without changing the effort.
    session.press("escape");
    await session.waitFor((s) => !s.includes("Maximum reasoning"), {
      message: "the picker to close on Esc",
    });
  });

  test("/effort high fast-path saves and notifies", async () => {
    session.run("/effort high");
    await session.waitForText("effort: high", { message: "the effort-saved notify" });
    expect(session.screen()).toContain("saved to profile personal");
  });
});
