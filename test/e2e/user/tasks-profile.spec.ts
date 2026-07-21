/**
 * tasks-profile.spec — transcribed from E2E-TESTING.md Part 1 §1.14 (jardopi-tasks
 * Kanban) and §1.15 (jardopi-profile board). Two standing-state board walks, both
 * pure UI (no model call) — the second of the two most deterministic Part-1 sections.
 *
 *   Do: `/tasks board` in a repo with a `tasks/` dir → Expect: a themed Kanban,
 *       one column per status, a compact card per task.
 *   Do: `/profile`                                    → Expect: the profile board,
 *       one row per profile with the active one marked, navigable.
 *
 * `/board` was merged into `/tasks` (the Kanban is `/tasks board`) — the doc's
 * older `/board` wording is honoured through that alias.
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

function selectedRow(screen: string): string {
  return screen.split("\n").find((line) => line.includes("→")) ?? "";
}

describe("tasks + profile boards", () => {
  let mock: MockModel;
  let env: AgentEnv;
  let session: TerminalSession;

  beforeAll(async () => {
    mock = await startMockModel();
    env = seedAgentDir({
      extensions: ["jardopi-tasks", "jardopi-profile"],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
      tasks: [{ id: "T-001", title: "Demo task for e2e", status: "todo", priority: "high" }],
    });
    session = await startPiSession(env, { model: "mock/mock-model", offline: true });
    await session.waitForText("mock-model", { message: "the session footer" });
  });

  afterEach((ctx) => {
    if (ctx.task.result?.state === "fail") {
      writeArtifacts(`tasks-profile-${ctx.task.name}`, session);
    }
  });

  afterAll(async () => {
    await stopPiSession(session);
    await mock.close();
    env.cleanup();
  });

  test("/tasks board renders the Kanban with the seeded card", async () => {
    session.run("/tasks board");
    await session.waitForText("esc close", { message: "the Kanban board" });

    const screen = session.screen();
    // Themed columns from the default status set …
    expect(screen).toContain("TODO");
    expect(screen).toContain("DOING");
    expect(screen).toContain("DONE");
    // … and the seeded task adopted from the project's bare `tasks/` dir.
    expect(screen).toContain("T-001");

    session.press("escape");
    await session.waitFor((s) => !s.includes("esc close"), {
      message: "the Kanban to dismiss",
    });
  });

  test("/profile board lists profiles with the active one marked", async () => {
    session.run("/profile");
    await session.waitForText("personal", { message: "the /profile board" });

    const screen = session.screen();
    // The seeded active profile is marked; a second profile is self-seeded.
    expect(selectedRow(screen)).toContain("personal");
    expect(screen).toContain("work");

    // Navigation moves the marker off the active row.
    const before = selectedRow(screen);
    session.press("down");
    await session.waitFor((s) => selectedRow(s) !== before && selectedRow(s) !== "", {
      message: "the profile selection to move after ↓",
    });

    session.press("escape");
    await session.waitFor((s) => !s.includes("work"), {
      message: "the /profile board to close on Esc",
    });
  });
});
