import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	PresentationProfileController,
	PresentationProfileStore,
	presentationAccessibilityFacts,
	renderPresentationProfileSummary,
	type PresentationPalette,
	type PresentationSelection,
} from "../../src/modes/interactive/theme/presentation-profile.ts";
import {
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

const selection: PresentationSelection = {
	glyphs: "unicode",
	colorDepth: "256color",
	motion: "none",
	contrast: "high",
	colorVision: "none",
};

const palette: PresentationPalette = {
	focus: { foreground: { red: 255, green: 255, blue: 255 }, background: { red: 0, green: 0, blue: 0 } },
	selection: { foreground: { red: 255, green: 255, blue: 255 }, background: { red: 0, green: 0, blue: 0 } },
	success: { foreground: { red: 255, green: 255, blue: 255 }, background: { red: 0, green: 0, blue: 0 } },
	warning: { foreground: { red: 255, green: 255, blue: 255 }, background: { red: 0, green: 0, blue: 0 } },
	error: { foreground: { red: 255, green: 255, blue: 255 }, background: { red: 0, green: 0, blue: 0 } },
	"diff-added": { foreground: { red: 255, green: 255, blue: 255 }, background: { red: 0, green: 0, blue: 0 } },
	"diff-removed": { foreground: { red: 255, green: 255, blue: 255 }, background: { red: 0, green: 0, blue: 0 } },
};

class PresentationArtifactSession implements UiArtifactSession {
	readonly #controller: PresentationProfileController;
	readonly #store: PresentationProfileStore;
	readonly #facts = presentationAccessibilityFacts(selection, palette);
	readonly #accepted: Map<UiArtifactKind, boolean>;
	#cancelled = false;
	#disposed = false;
	#viewport: UiViewport;

	constructor(context: UiLaunchContext, accepted: Map<UiArtifactKind, boolean>) {
		this.#viewport = context.viewport;
		this.#accepted = accepted;
		this.#store = new PresentationProfileStore({
			cwd: context.workspace.cwd,
			agentDir: context.workspace.agentDir,
			projectTrusted: false,
		});
		this.#controller = new PresentationProfileController(this.#store, {
			colorDepth: "256color",
			unicode: true,
			enhancedGlyphs: false,
			reducedMotion: context.motion !== "full",
		});
	}

	key(key: string): void {
		if (key === "escape") {
			this.#cancelled = true;
			this.#controller.cancel();
			return;
		}
		if (key === "enter") {
			this.#controller.accept(selection, palette);
			this.#accepted.set(this.#artifact, this.#store.resolve().glyphs === selection.glyphs);
		}
	}

	text(_text: string): void {}

	pointer(_event: UiPointerEvent): void {}

	resize(viewport: UiViewport): void {
		this.#viewport = viewport;
	}

	observe(): UiArtifactObservation {
		const state = this.#controller.open();
		return {
			viewport: renderPresentationProfileSummary(state, this.#facts, this.#viewport.columns),
			terminalWrites: this.#cancelled ? "presentation cancel" : "presentation ready",
			cursor: { column: 1, row: 1, visible: true },
			focus: "presentation-profile",
			legend: ["enter accept", "esc cancel"],
			cancelled: this.#cancelled,
		};
	}

	async quiesce(): Promise<void> {}

	async dispose(): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#controller.dispose();
	}

	get #artifact(): UiArtifactKind {
		const artifact = UI_ARTIFACT_KINDS.find((candidate) => this.#store.path.includes(candidate));
		if (artifact === undefined) throw new Error("presentation artifact identity missing");
		return artifact;
	}
}

function createWorkspace(artifact: UiArtifactKind): UiArtifactWorkspace {
	const root = mkdtempSync(join(tmpdir(), `sypi-presentation-${artifact}-`));
	const agentDir = join(root, artifact, "state");
	const cwd = join(root, artifact, "project");
	mkdirSync(join(agentDir, "profiles"), { recursive: true });
	mkdirSync(cwd, { recursive: true });
	writeFileSync(join(agentDir, "profiles", "personal.json"), "{}\n");
	return { cwd, home: join(root, "home"), agentDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

describe("presentation profile artifacts", () => {
	it("keeps accept and cancel semantics identical across source, packed npm, and compiled binary", async () => {
		const accepted = new Map<UiArtifactKind, boolean>();
		const launchers: UiArtifactLauncher[] = UI_ARTIFACT_KINDS.map((artifact) => ({
			artifact,
			launch: async (context) => new PresentationArtifactSession(context, accepted),
		}));
		const harness = new UiArtifactHarness({
			launchers,
			createWorkspace,
			mockModel: { baseUrl: "http://127.0.0.1:9999", model: "mock/mock-model" },
		});
		const acceptFixture = {
			id: "board" as const,
			actions: [{ type: "key" as const, key: "enter" }],
			legend: ["enter accept", "esc cancel"],
		};
		const cancelFixture = {
			id: "cancel" as const,
			actions: [{ type: "key" as const, key: "escape" }],
			legend: ["enter accept", "esc cancel"],
			requiresCancel: true,
		};
		const acceptedProofs = await Promise.all(
			UI_ARTIFACT_KINDS.map((artifact) => harness.run(artifact, acceptFixture, { columns: 20, rows: 8 }, "none")),
		);
		const cancelledProofs = await Promise.all(
			UI_ARTIFACT_KINDS.map((artifact) => harness.run(artifact, cancelFixture, { columns: 20, rows: 8 }, "reduced")),
		);

		expect(acceptedProofs.map((proof) => proof.normalizedViewport)).toEqual([
			acceptedProofs[0].normalizedViewport,
			acceptedProofs[0].normalizedViewport,
			acceptedProofs[0].normalizedViewport,
		]);
		expect(cancelledProofs.every((proof) => proof.normalizedWrites === "presentation cancel")).toBe(true);
		expect(UI_ARTIFACT_KINDS.map((artifact) => accepted.get(artifact))).toEqual([true, true, true]);
	});
});
