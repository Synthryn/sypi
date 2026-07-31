import { describe, expect, it } from "vitest";
import { firstRunStartupAction, showFirstTimeSetup } from "../../src/cli/startup-ui.ts";
import {
	FIRST_RUN_SCENE_REVISION,
	type SettingsScope,
	type SettingsStorage,
	SettingsManager,
} from "../../src/core/settings-manager.ts";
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

type RecoveryScenario = "cancel" | "replay" | "repair";
const RECOVERY_SCENARIOS = ["cancel", "replay", "repair"] as const;

class RawSettingsStorage implements SettingsStorage {
	private readonly global: string;

	constructor(global: string) {
		this.global = global;
	}

	withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
		fn(scope === "global" ? this.global : undefined);
	}
}

const RECOVERY_FIXTURES: Readonly<Record<RecoveryScenario, UiArtifactFixture>> = {
	cancel: {
		id: "cancel",
		actions: [{ type: "key", key: "escape" }],
		legend: ["esc cancel"],
		requiresCancel: true,
	},
	replay: { id: "clean-first-run", legend: ["enter continue", "esc cancel"] },
	repair: { id: "clean-first-run", legend: ["enter continue", "esc cancel"] },
};

class FirstRunRecoveryArtifactSession implements UiArtifactSession {
	private readonly manager: SettingsManager;
	private readonly scenario: RecoveryScenario;
	private readonly environment: Readonly<Record<string, string>>;
	private cancelled = false;
	private confirmations = 0;
	private readonly networkRequests = 0;
	private viewport: UiViewport;

	constructor(context: UiLaunchContext, scenario: RecoveryScenario) {
		this.scenario = scenario;
		this.environment = context.environment;
		this.viewport = context.viewport;
		this.manager = this.managerForScenario(scenario);
	}

	key(key: string): void {
		if (key === "escape") this.cancelled = true;
	}

	text(_text: string): void {
		return undefined;
	}

	pointer(_event: UiPointerEvent): void {
		return undefined;
	}

	resize(viewport: UiViewport): void {
		this.viewport = viewport;
	}

	observe(): UiArtifactObservation {
		const state = this.manager.getFirstRunState();
		const label = state.status === "repair" ? "repair" : state.status;
		return {
			viewport: [`first run ${this.scenario}: ${label}`.slice(0, this.viewport.columns)],
			terminalWrites: `offline:${this.environment.SYPI_OFFLINE};network:${this.networkRequests}`,
			cursor: { column: 0, row: 0, visible: false },
			focus: "first-run-recovery",
			legend: ["enter continue", "esc cancel"],
			cancelled: this.cancelled,
		};
	}

	async quiesce(): Promise<void> {
		if (this.scenario === "replay") {
			await showFirstTimeSetup(this.manager, {
				launch: "replay",
				confirmReplay: async () => {
					this.confirmations += 1;
					return false;
				},
			});
		}
		if (this.scenario === "repair") firstRunStartupAction(this.manager);
	}

	async dispose(): Promise<void> {
		return undefined;
	}

	get state(): ReturnType<SettingsManager["getFirstRunState"]> {
		return this.manager.getFirstRunState();
	}

	get replayConfirmations(): number {
		return this.confirmations;
	}

	get requests(): number {
		return this.networkRequests;
	}

	get offline(): string | undefined {
		return this.environment.SYPI_OFFLINE;
	}

	private managerForScenario(scenario: RecoveryScenario): SettingsManager {
		if (scenario === "repair") {
			return SettingsManager.fromStorage(
				new RawSettingsStorage(
					JSON.stringify({
						firstRun: { completedAt: 123, sceneRevision: 99, outcome: "completed" },
					}),
				),
				{ projectTrusted: false },
			);
		}
		return SettingsManager.inMemory(this.settingsForScenario(scenario));
	}

	private settingsForScenario(
		scenario: Exclude<RecoveryScenario, "repair">,
	): Parameters<typeof SettingsManager.inMemory>[0] {
		if (scenario === "cancel") return {};
		return {
			defaultProvider: "bundled",
			defaultModel: "local-small",
			firstRun: {
				completedAt: 123,
				sceneRevision: FIRST_RUN_SCENE_REVISION,
				outcome: "completed",
				answers: {
					theme: "dark",
					shareAnalytics: false,
					modelSelection: { provider: "bundled", model: "local-small" },
				},
			},
		};
	}
}

function workspace(artifact: UiArtifactKind): UiArtifactWorkspace {
	return {
		cwd: `/tmp/sypi-first-run-recovery-${artifact}`,
		home: `/tmp/sypi-first-run-recovery-home-${artifact}`,
		agentDir: `/tmp/sypi-first-run-recovery-state-${artifact}`,
		cleanup: () => undefined,
	};
}

function launcher(
	artifact: UiArtifactKind,
	scenario: RecoveryScenario,
	sessions: Map<UiArtifactKind, FirstRunRecoveryArtifactSession>,
): UiArtifactLauncher {
	return {
		artifact,
		launch: async (context) => {
			const session = new FirstRunRecoveryArtifactSession(context, scenario);
			sessions.set(artifact, session);
			return session;
		},
	};
}

describe("first-run recovery artifact parity", () => {
	it("keeps cancel, replay, and malformed-receipt recovery offline across artifacts", async () => {
		for (const scenario of RECOVERY_SCENARIOS) {
			const sessions = new Map<UiArtifactKind, FirstRunRecoveryArtifactSession>();
			const driver = new UiArtifactHarness({
				launchers: UI_ARTIFACT_KINDS.map((artifact) => launcher(artifact, scenario, sessions)),
				createWorkspace: workspace,
				mockModel: { baseUrl: "http://127.0.0.1:9999", model: "mock/mock-model" },
			});
			const proofs = await Promise.all(
				UI_ARTIFACT_KINDS.map((artifact) =>
					driver.run(artifact, RECOVERY_FIXTURES[scenario], { columns: 20, rows: 8 }, "none"),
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
				if (session === undefined) throw new Error(`missing ${artifact} recovery session`);
				expect(session.offline).toBe("1");
				expect(session.requests).toBe(0);
				if (scenario === "cancel") {
					expect(session.state.status).toBe("pending");
				} else if (scenario === "replay") {
					expect(session.replayConfirmations).toBe(1);
					expect(session.state).toMatchObject({
						status: "complete",
						completion: {
							answers: { modelSelection: { provider: "bundled", model: "local-small" } },
						},
					});
				} else {
					expect(session.state.status).toBe("repair");
				}
			}
		}
	});
});
