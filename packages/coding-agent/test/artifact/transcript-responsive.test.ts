import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Text, visibleWidth } from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { TranscriptComponent } from "../../src/modes/interactive/components/transcript.ts";
import { initTheme } from "../../src/modes/interactive/theme/theme.ts";
import {
  UI_ARTIFACT_KINDS,
  UiArtifactHarness,
  type UiArtifactLauncher,
  type UiArtifactObservation,
  type UiArtifactSession,
  type UiArtifactWorkspace,
  type UiLaunchContext,
  type UiPointerEvent,
  type UiViewport,
} from "./ui-harness.ts";

const transcriptFixture = {
  id: "streaming" as const,
  legend: ["enter send", "esc cancel"],
};

class TranscriptArtifactSession implements UiArtifactSession {
  private readonly transcript = new TranscriptComponent();
  private viewport: UiViewport;
  private writes = "";
  private cancelled = false;

  constructor(context: UiLaunchContext) {
    this.viewport = context.viewport;
    this.transcript.appendSettled(new Text("settled context", 0, 0));
    this.transcript.appendLive(new Text("streaming 界 output remains visible", 0, 0));
  }

  key(key: string): void {
    this.writes += `key:${key};`;
    if (key === "escape") this.cancelled = true;
  }

  text(value: string): void {
    this.writes += `text:${value};`;
  }

  pointer(event: UiPointerEvent): void {
    this.writes += `pointer:${event.column},${event.row};`;
  }

  resize(viewport: UiViewport): void {
    this.viewport = viewport;
    this.writes += `resize:${viewport.columns}x${viewport.rows};`;
  }

  observe(): UiArtifactObservation {
    const lines = this.transcript.renderViewport(this.viewport.columns, this.viewport.rows);
    return {
      viewport: lines,
      terminalWrites: this.writes,
      cursor: { column: 0, row: 0, visible: true },
      focus: "composer",
      legend: this.transcript.legend(),
      cancelled: this.cancelled,
    };
  }

  async quiesce(): Promise<void> {}

  async dispose(): Promise<void> {}
}

function launcher(artifact: (typeof UI_ARTIFACT_KINDS)[number]): UiArtifactLauncher {
  return {
    artifact,
    launch: async (context): Promise<UiArtifactSession> => new TranscriptArtifactSession(context),
  };
}

async function workspace(): Promise<UiArtifactWorkspace> {
  const cwd = await mkdtemp(join(tmpdir(), "sypi-transcript-artifact-"));
  return {
    cwd,
    home: join(cwd, "home"),
    agentDir: join(cwd, "state"),
    cleanup: async (): Promise<void> => rm(cwd, { recursive: true, force: true }),
  };
}

describe("responsive transcript artifact parity", () => {
  beforeAll(() => {
    initTheme(undefined, false);
  });

  it("keeps the 20-column streaming transcript identical across shipped artifacts", async () => {
    const harness = new UiArtifactHarness({
      launchers: UI_ARTIFACT_KINDS.map(launcher),
      createWorkspace: workspace,
      mockModel: { baseUrl: "http://127.0.0.1:9999", model: "mock/mock-model" },
    });
    const proofs = await Promise.all(
      UI_ARTIFACT_KINDS.map((artifact) =>
        harness.run(artifact, transcriptFixture, { columns: 20, rows: 8 }, "none"),
      ),
    );
    const semantics = proofs.map((proof) => ({
      viewport: proof.normalizedViewport,
      focus: proof.focus,
      legend: proof.legend,
    }));
    expect(semantics[0]).toEqual(semantics[1]);
    expect(semantics[1]).toEqual(semantics[2]);
    for (const proof of proofs) {
      for (const line of proof.normalizedViewport)
        expect(visibleWidth(line)).toBeLessThanOrEqual(20);
      expect(proof.focus).toBe("composer");
    }
  });
});
