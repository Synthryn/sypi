import { describe, expect, it } from "vitest";
import { UI_ARTIFACT_FIXTURES, UI_MOTION_LEVELS, UI_VIEWPORTS } from "./fixtures/ui-fixtures.ts";
import {
  createUiArtifactEnvironment,
  DeterministicClock,
  UI_ARTIFACT_KINDS,
  UiArtifactHarness,
  type UiArtifactKind,
  type UiArtifactLauncher,
  type UiArtifactObservation,
  type UiArtifactSession,
  type UiArtifactWorkspace,
  type UiLaunchContext,
  type UiPointerEvent,
  type UiViewport,
} from "./ui-harness.ts";

const initialEnvironment = { ...process.env };
const initialSetTimeout = globalThis.setTimeout;

function assertProcessGlobalsRestored(): void {
  if (globalThis.setTimeout !== initialSetTimeout) throw new Error("global timer changed");
  const keys = new Set([...Object.keys(initialEnvironment), ...Object.keys(process.env)]);
  for (const key of keys) {
    if (process.env[key] !== initialEnvironment[key])
      throw new Error(`process environment changed: ${key}`);
  }
}

class FixtureSession implements UiArtifactSession {
  private readonly context: UiLaunchContext;
  private readonly faults: Readonly<{ overflow?: boolean; postTeardownWrite?: boolean }>;
  private writes = "\x1b[32msypi\x1b[0m";
  private cursor = { column: 1, row: 1, visible: true };
  private focus: string | undefined;
  private cancelled = false;
  private disposed = false;
  private viewport: UiViewport;

  constructor(
    context: UiLaunchContext,
    faults: Readonly<{ overflow?: boolean; postTeardownWrite?: boolean }> = {},
  ) {
    this.context = context;
    this.faults = faults;
    this.viewport = context.viewport;
  }

  key(key: string): void {
    this.writes += ` key:${key}`;
    if (key === "escape") this.cancelled = true;
  }

  text(text: string): void {
    this.writes += ` text:${text}`;
    this.focus = "picker-search";
  }

  pointer(event: UiPointerEvent): void {
    this.writes += ` pointer:${event.column},${event.row}`;
    this.focus = "pointer-focus";
    this.cursor = { column: event.column, row: event.row, visible: true };
  }

  resize(viewport: UiViewport): void {
    this.writes += ` resize:${viewport.columns}x${viewport.rows}`;
    this.viewport = viewport;
  }

  observe(): UiArtifactObservation {
    const label =
      this.faults.overflow === true
        ? "x".repeat(this.viewport.columns + 1)
        : `sypi ${this.context.fixture.id}`.slice(0, this.viewport.columns);
    return {
      viewport: [label],
      terminalWrites: this.writes,
      cursor: this.cursor,
      focus: this.focus,
      legend: this.context.fixture.legend,
      cancelled: this.cancelled,
    };
  }

  async quiesce(): Promise<void> {
    if (this.disposed && this.faults.postTeardownWrite === true) this.writes += " late";
  }

  async dispose(): Promise<void> {
    this.disposed = true;
  }
}

function workspace(): UiArtifactWorkspace {
  return {
    cwd: "/tmp/sypi-ui-project",
    home: "/tmp/sypi-ui-home",
    agentDir: "/tmp/sypi-ui-state",
    cleanup: (): void => {},
  };
}

function launcher(
  artifact: UiArtifactKind,
  faults: Readonly<{ overflow?: boolean; postTeardownWrite?: boolean }> = {},
): UiArtifactLauncher {
  return {
    artifact,
    launch: async (context): Promise<UiArtifactSession> => new FixtureSession(context, faults),
  };
}

function harness(
  faults: Readonly<{ overflow?: boolean; postTeardownWrite?: boolean }> = {},
): UiArtifactHarness {
  return new UiArtifactHarness({
    launchers: UI_ARTIFACT_KINDS.map((artifact) => launcher(artifact, faults)),
    createWorkspace: workspace,
    mockModel: { baseUrl: "http://127.0.0.1:9999", model: "mock/mock-model" },
  });
}

describe("ui artifact harness", () => {
  it("keeps fixture semantics identical across source, packed npm, and host binary", async () => {
    const driver = harness();
    for (const fixture of UI_ARTIFACT_FIXTURES) {
      for (const viewport of UI_VIEWPORTS) {
        for (const motion of UI_MOTION_LEVELS) {
          const proofs = await Promise.all(
            UI_ARTIFACT_KINDS.map((artifact) => driver.run(artifact, fixture, viewport, motion)),
          );
          const semantics = proofs.map((proof) => ({
            viewport: proof.normalizedViewport,
            writes: proof.normalizedWrites,
            cursor: proof.cursor,
            focus: proof.focus,
            legend: proof.legend,
            events: proof.eventTrace.map((event) => event.event),
          }));
          expect(semantics[0]).toEqual(semantics[1]);
          expect(semantics[1]).toEqual(semantics[2]);
        }
      }
      assertProcessGlobalsRestored();
    }
  });

  it("reports fixture, artifact, viewport, motion, normalized bytes, and trace on overflow", async () => {
    await expect(
      harness({ overflow: true }).run(
        "source",
        UI_ARTIFACT_FIXTURES[0],
        { columns: 20, rows: 8 },
        "none",
      ),
    ).rejects.toThrow(
      /clean-first-run[\s\S]*source[\s\S]*20x8[\s\S]*none[\s\S]*normalized bytes[\s\S]*event trace/u,
    );
    assertProcessGlobalsRestored();
  });

  it("rejects writes after terminal teardown", async () => {
    const teardown = UI_ARTIFACT_FIXTURES.find((fixture) => fixture.id === "teardown");
    if (teardown === undefined) throw new Error("teardown fixture missing");
    await expect(
      harness({ postTeardownWrite: true }).run(
        "compiled-binary",
        teardown,
        { columns: 80, rows: 24 },
        "full",
      ),
    ).rejects.toThrow("post-teardown terminal write");
    assertProcessGlobalsRestored();
  });

  it("uses an injected clock without global timer replacement", () => {
    const clock = new DeterministicClock();
    const events: string[] = [];
    clock.schedule(20, () => events.push("later"));
    clock.schedule(10, () => events.push("first"));
    clock.advance(10);
    expect(events).toEqual(["first"]);
    expect(clock.pending()).toBe(1);
    clock.advance(10);
    expect(events).toEqual(["first", "later"]);
    expect(clock.pending()).toBe(0);
    assertProcessGlobalsRestored();
  });

  it("builds credential-free fixed-capability child environment", () => {
    const environment = createUiArtifactEnvironment(workspace(), "reduced", {
      baseUrl: "http://127.0.0.1:9999",
      model: "mock/mock-model",
    });
    expect(environment).toMatchObject({
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      SYPI_CODING_AGENT_DIR: "/tmp/sypi-ui-state",
      SYPI_MOTION: "reduced",
      SYPI_OFFLINE: "1",
      TERM: "xterm-256color",
    });
    expect(Object.keys(environment).some((key) => /key|token|secret|credential/iu.test(key))).toBe(
      false,
    );
    assertProcessGlobalsRestored();
  });
});
