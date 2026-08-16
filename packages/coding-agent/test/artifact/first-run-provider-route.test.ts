import { setKeybindings } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { KeybindingsManager } from "../../src/core/keybindings.ts";
import {
  FirstTimeSetupComponent,
  type FirstRunProviderCatalog,
  type FirstRunProviderRoute,
  type FirstTimeSetupResult,
} from "../../src/modes/interactive/components/first-time-setup.ts";
import { initTheme } from "../../src/modes/interactive/theme/theme.ts";
import {
  UI_ARTIFACT_KINDS,
  UiArtifactHarness,
  type UiArtifactFixture,
  type UiArtifactKind,
  type UiArtifactLauncher,
  type UiArtifactObservation,
  type UiArtifactSession,
  type UiArtifactWorkspace,
  type UiLaunchContext,
  type UiPointerEvent,
  type UiViewport,
} from "./ui-harness.ts";

const PROVIDER_ROUTE_ARTIFACT_SCENARIO = "provider-route-offline";

const PROVIDER_CATALOG: FirstRunProviderCatalog = {
  providers: [
    {
      id: "bundled",
      name: "bundled provider",
      configured: false,
      models: [{ provider: "bundled", model: "local-small" }],
    },
  ],
};

const PROVIDER_ROUTE_FIXTURE: UiArtifactFixture = {
  id: "clean-first-run",
  actions: [
    { type: "key", key: "\n" },
    { type: "key", key: "\n" },
    { type: "key", key: "\n" },
    { type: "key", key: "j" },
    { type: "key", key: "j" },
    { type: "key", key: "j" },
    { type: "key", key: "\n" },
  ],
  legend: ["enter choose", "esc setup options"],
};

class ProviderRouteArtifactSession implements UiArtifactSession {
  private readonly component: FirstTimeSetupComponent;
  private readonly catalogRequests: boolean[] = [];
  private readonly context: UiLaunchContext;
  private result: FirstTimeSetupResult | undefined;
  private viewport: UiViewport;

  constructor(context: UiLaunchContext) {
    this.context = context;
    this.viewport = context.viewport;
    initTheme("dark");
    setKeybindings(new KeybindingsManager());
    const providerRoute: FirstRunProviderRoute = {
      catalog: async (allowNetwork) => {
        this.catalogRequests.push(allowNetwork);
        return PROVIDER_CATALOG;
      },
      authorize: async () =>
        Promise.reject(new Error("provider: authorization is not part of offline route")),
    };
    this.component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: context.motion,
      providerRoute,
      onThemePreview: () => undefined,
      onSubmit: (result) => {
        this.result = result;
      },
      onCancel: () => undefined,
    });
  }

  key(key: string): void {
    this.component.handleInput(key);
  }

  text(text: string): void {
    this.component.handleInput(text);
  }

  pointer(event: UiPointerEvent): void {
    this.component.inputLayer.handleInput({
      type: "pointer",
      action: event.release === true ? "release" : "press",
      button: event.button ?? 0,
      column: event.column,
      row: event.row,
      rawButton: event.button ?? 0,
      data: "",
    });
  }

  resize(viewport: UiViewport): void {
    this.viewport = viewport;
  }

  observe(): UiArtifactObservation {
    return {
      viewport: this.component.render(this.viewport.columns),
      terminalWrites: `${PROVIDER_ROUTE_ARTIFACT_SCENARIO}:${this.catalogRequests.join(",")}`,
      cursor: { column: 0, row: 0, visible: false },
      focus: "first-run-provider-route",
      legend: ["enter choose", "esc setup options"],
      cancelled: false,
    };
  }

  async quiesce(): Promise<void> {}

  async dispose(): Promise<void> {
    this.component.dispose();
  }

  get outcome(): FirstTimeSetupResult | undefined {
    return this.result;
  }

  get requests(): readonly boolean[] {
    return this.catalogRequests;
  }

  get environment(): Readonly<Record<string, string>> {
    return this.context.environment;
  }
}

function workspace(artifact: UiArtifactKind): UiArtifactWorkspace {
  return {
    cwd: `/tmp/sypi-provider-route-${artifact}`,
    home: `/tmp/sypi-provider-route-home-${artifact}`,
    agentDir: `/tmp/sypi-provider-route-state-${artifact}`,
    cleanup: () => undefined,
  };
}

function launcher(
  artifact: UiArtifactKind,
  sessions: Map<UiArtifactKind, ProviderRouteArtifactSession>,
): UiArtifactLauncher {
  return {
    artifact,
    launch: async (context) => {
      const session = new ProviderRouteArtifactSession(context);
      sessions.set(artifact, session);
      return session;
    },
  };
}

describe("provider-route-offline", () => {
  it("keeps the credentialless offline route equivalent across artifact kinds", async () => {
    const sessions = new Map<UiArtifactKind, ProviderRouteArtifactSession>();
    const driver = new UiArtifactHarness({
      launchers: UI_ARTIFACT_KINDS.map((artifact) => launcher(artifact, sessions)),
      createWorkspace: workspace,
      mockModel: { baseUrl: "http://127.0.0.1:9999", model: "mock/mock-model" },
    });

    const proofs = await Promise.all(
      UI_ARTIFACT_KINDS.map((artifact) =>
        driver.run(artifact, PROVIDER_ROUTE_FIXTURE, { columns: 20, rows: 24 }, "none"),
      ),
    );
    const semantics = proofs.map((proof) => ({
      viewport: proof.normalizedViewport,
      writes: proof.normalizedWrites,
      focus: proof.focus,
      legend: proof.legend,
      events: proof.eventTrace.map((event) => event.event),
    }));
    expect(semantics[0]).toEqual(semantics[1]);
    expect(semantics[1]).toEqual(semantics[2]);

    for (const artifact of UI_ARTIFACT_KINDS) {
      const session = sessions.get(artifact);
      if (session === undefined) throw new Error(`missing ${artifact} provider-route session`);
      expect(session.environment.SYPI_OFFLINE).toBe("1");
      expect(session.requests).toEqual([false]);
      expect(session.outcome).toEqual({
        kind: "completed",
        theme: "synthryn",
        shareAnalytics: true,
      });
    }
  });
});
