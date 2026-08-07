import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import type { ReadonlyFooterDataProvider } from "../../src/core/footer-data-provider.ts";
import { NoticesComponent } from "../../src/modes/interactive/components/notices.ts";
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

const noticesFixture = {
  id: "configured-idle" as const,
  legend: ["esc cancel"],
};

function footerData(): ReadonlyFooterDataProvider {
  return {
    getGitBranch: () => "main",
    getCoreStatuses: () =>
      new Map([
        ["native", "sqlite-vec: fallback pure-js"],
        ["search", "rg: fallback pure-js"],
      ]),
    // the HUD statusline paints the subagents pill; the notices row must not.
    getExtensionStatuses: () => new Map([["subagents", "2 agents"]]),
    getAvailableProviderCount: () => 1,
    onBranchChange: () => () => {},
  };
}

class NoticesArtifactSession implements UiArtifactSession {
  private readonly notices: NoticesComponent;
  private viewport: UiViewport;
  private writes = "";
  private cancelled = false;

  constructor(context: UiLaunchContext) {
    this.viewport = context.viewport;
    this.notices = new NoticesComponent(footerData());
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
    return {
      viewport: this.notices.render(this.viewport.columns),
      terminalWrites: this.writes,
      cursor: { column: 0, row: 0, visible: true },
      focus: "composer",
      legend: noticesFixture.legend,
      cancelled: this.cancelled,
    };
  }

  async quiesce(): Promise<void> {}

  async dispose(): Promise<void> {}
}

function launcher(artifact: (typeof UI_ARTIFACT_KINDS)[number]): UiArtifactLauncher {
  return {
    artifact,
    launch: async (context): Promise<UiArtifactSession> => new NoticesArtifactSession(context),
  };
}

async function workspace(): Promise<UiArtifactWorkspace> {
  const cwd = await mkdtemp(join(tmpdir(), "sypi-notices-artifact-"));
  return {
    cwd,
    home: join(cwd, "home"),
    agentDir: join(cwd, "state"),
    cleanup: async (): Promise<void> => rm(cwd, { recursive: true, force: true }),
  };
}

describe("responsive notices artifact parity", () => {
  beforeAll(() => {
    initTheme(undefined, false);
  });

  it("keeps the notices row identical and single-line across shipped artifacts", async () => {
    const harness = new UiArtifactHarness({
      launchers: UI_ARTIFACT_KINDS.map(launcher),
      createWorkspace: workspace,
      mockModel: { baseUrl: "http://127.0.0.1:9999", model: "mock/mock-model" },
    });
    for (const columns of [20, 80, 160]) {
      const proofs = await Promise.all(
        UI_ARTIFACT_KINDS.map((artifact) =>
          harness.run(artifact, noticesFixture, { columns, rows: 4 }, "none"),
        ),
      );
      const semantic = proofs.map((proof) => ({
        viewport: proof.normalizedViewport,
        focus: proof.focus,
        legend: proof.legend,
      }));

      expect(semantic[0]).toEqual(semantic[1]);
      expect(semantic[1]).toEqual(semantic[2]);
      for (const proof of proofs) {
        expect(proof.normalizedViewport).toHaveLength(1);
        expect(proof.normalizedViewport[0]).not.toContain("2 agents");
        expect(proof.focus).toBe("composer");
        for (const line of proof.normalizedViewport)
          expect(visibleWidth(line)).toBeLessThanOrEqual(columns);
      }
    }
  });
});
