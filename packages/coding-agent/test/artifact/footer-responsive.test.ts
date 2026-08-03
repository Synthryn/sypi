import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import type { AgentSession } from "../../src/core/agent-session.ts";
import type { ReadonlyFooterDataProvider } from "../../src/core/footer-data-provider.ts";
import { FooterComponent } from "../../src/modes/interactive/components/footer.ts";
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

const footerFixture = {
  id: "configured-idle" as const,
  legend: ["esc cancel"],
};

function session(cwd: string): AgentSession {
  return {
    state: {
      model: { id: "mock-model", provider: "mock", contextWindow: 200_000, reasoning: true },
      thinkingLevel: "high",
    },
    isStreaming: true,
    isBashRunning: false,
    isCompacting: false,
    sessionManager: {
      getEntries: () => [],
      getCwd: () => cwd,
      getSessionName: () => "",
    },
    getContextUsage: () => ({ contextWindow: 200_000, percent: 0 }),
    getActiveProfileName: () => "personal",
    modelRuntime: { isUsingOAuth: () => false },
  } as unknown as AgentSession;
}

function footerData(): ReadonlyFooterDataProvider {
  return {
    getGitBranch: () => "main",
    getCoreStatuses: () => new Map<string, string>(),
    getExtensionStatuses: () => new Map<string, string>(),
    getAvailableProviderCount: () => 1,
    onBranchChange: () => () => {},
  };
}

class FooterArtifactSession implements UiArtifactSession {
  private readonly footer: FooterComponent;
  private viewport: UiViewport;
  private writes = "";
  private cancelled = false;

  constructor(context: UiLaunchContext) {
    this.viewport = context.viewport;
    this.footer = new FooterComponent(session(context.workspace.cwd), footerData());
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
      viewport: this.footer.render(this.viewport.columns),
      terminalWrites: this.writes,
      cursor: { column: 0, row: 0, visible: true },
      focus: "composer",
      legend: footerFixture.legend,
      cancelled: this.cancelled,
    };
  }

  async quiesce(): Promise<void> {}

  async dispose(): Promise<void> {}
}

function launcher(artifact: (typeof UI_ARTIFACT_KINDS)[number]): UiArtifactLauncher {
  return {
    artifact,
    launch: async (context): Promise<UiArtifactSession> => new FooterArtifactSession(context),
  };
}

async function workspace(): Promise<UiArtifactWorkspace> {
  const cwd = await mkdtemp(join(tmpdir(), "sypi-footer-artifact-"));
  return {
    cwd,
    home: join(cwd, "home"),
    agentDir: join(cwd, "state"),
    cleanup: async (): Promise<void> => rm(cwd, { recursive: true, force: true }),
  };
}

describe("responsive footer artifact parity", () => {
  beforeAll(() => {
    initTheme(undefined, false);
  });

  it("keeps the 20-column active footer identical across shipped artifacts", async () => {
    const harness = new UiArtifactHarness({
      launchers: UI_ARTIFACT_KINDS.map(launcher),
      createWorkspace: workspace,
      mockModel: { baseUrl: "http://127.0.0.1:9999", model: "mock/mock-model" },
    });
    const proofs = await Promise.all(
      UI_ARTIFACT_KINDS.map((artifact) =>
        harness.run(artifact, footerFixture, { columns: 20, rows: 4 }, "none"),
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
      expect(proof.normalizedViewport).toEqual(["working · esc cancel"]);
      expect(proof.focus).toBe("composer");
      for (const line of proof.normalizedViewport)
        expect(visibleWidth(line)).toBeLessThanOrEqual(20);
    }
  });
});
