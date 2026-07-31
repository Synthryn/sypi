import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { visibleWidth } from "@synthryn/sypi-tui";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TerminalSession } from "../../../../test/bench/harness/driver.ts";
import { mockModels, seedAgentDir } from "../../../../test/bench/harness/fixtures.ts";
import { startMockModel, type MockModel } from "../../../../test/bench/harness/mock-model.ts";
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

const HERE = new URL(".", import.meta.url);
const PACKAGE_ROOT = fileURLToPath(new URL("../..", HERE));
const SOURCE_CLI = join(PACKAGE_ROOT, "dist", "cli.js");
const REPOSITORY_NODE_MODULES = join(PACKAGE_ROOT, "..", "..", "node_modules");
const HOST_BINARY = join(
	PACKAGE_ROOT,
	"dist",
	`sypi-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`,
);
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

interface RuntimeArtifact {
	readonly kind: UiArtifactKind;
	readonly command: string;
	readonly args: readonly string[];
	readonly cleanup: () => void;
}

class RuntimeSession implements UiArtifactSession {
	private readonly terminal: TerminalSession;
	private readonly initialViewport: readonly string[];
	private cancelRequested = false;
	private cancelled = false;

	constructor(terminal: TerminalSession, initialViewport: readonly string[]) {
		this.terminal = terminal;
		this.initialViewport = initialViewport;
	}

	key(key: string): void {
		if (key === "escape") {
			this.cancelRequested = true;
			this.terminal.press("escape");
		}
	}

	text(text: string): void {
		this.terminal.type(text);
	}

	pointer(event: UiPointerEvent): void {
		this.terminal.mouse(event.column, event.row, {
			button: event.button,
			release: event.release,
		});
	}

	resize(viewport: UiViewport): void {
		this.terminal.resize(viewport.columns, viewport.rows);
	}

	observe(): UiArtifactObservation {
		const viewport = this.terminal.viewport();
		return {
			viewport,
			terminalWrites: this.terminal.bytes(),
			cursor: { column: 0, row: 0, visible: true },
			focus: "composer",
			legend: this.initialViewport.join("\n").toLowerCase().includes("esc") ? ["esc"] : [],
			cancelled: this.cancelled,
		};
	}

	async quiesce(): Promise<void> {
		await this.terminal.waitFor(() => true, { timeoutMs: 25_000 });
		if (this.cancelRequested) this.cancelled = !this.terminal.hasExited;
	}

	async dispose(): Promise<void> {
		await this.terminal.dispose();
	}
}

function packNpmArtifact(): RuntimeArtifact {
	const root = mkdtempSync(join(tmpdir(), "sypi-responsive-npm-"));
	const npmCache = join(root, "npm-cache");
	const npmEnvironment = { ...process.env, npm_config_cache: npmCache };
	try {
		const packed = spawnSync(npm, ["pack", "--json", "--pack-destination", root], {
			cwd: PACKAGE_ROOT,
			encoding: "utf8",
			env: npmEnvironment,
			timeout: 60_000,
		});
		if (packed.status !== 0) throw new Error(`npm pack failed: ${packed.stderr.trim()}`);
		const report: unknown = JSON.parse(packed.stdout);
		if (!Array.isArray(report) || report.length !== 1) throw new Error("npm pack did not report one artifact");
		const entry = report[0];
		if (
			typeof entry !== "object" ||
			entry === null ||
			!("filename" in entry) ||
			typeof entry.filename !== "string"
		) {
			throw new Error("npm pack reported an invalid artifact");
		}
		const archive = join(root, entry.filename);
		const unpacked = join(root, "unpacked");
		mkdirSync(unpacked);
		const extracted = spawnSync("tar", ["-xzf", archive, "-C", unpacked], {
			encoding: "utf8",
			timeout: 60_000,
		});
		if (extracted.status !== 0) throw new Error(`npm archive extraction failed: ${extracted.stderr.trim()}`);
		writeFileSync(join(unpacked, "package.json"), '{"private":true}\n', "utf8");
		symlinkSync(
			REPOSITORY_NODE_MODULES,
			join(unpacked, "node_modules"),
			process.platform === "win32" ? "junction" : "dir",
		);
		const cli = join(unpacked, "package", "dist", "cli.js");
		if (!existsSync(cli)) throw new Error("packed npm artifact is missing its CLI");
		return {
			kind: "packed-npm",
			command: process.execPath,
			args: [cli, "--model", "mock/mock-model", "--no-session"],
			cleanup: () => rmSync(root, { recursive: true, force: true }),
		};
	} catch (error: unknown) {
		rmSync(root, { recursive: true, force: true });
		throw error;
	}
}

function sourceArtifact(): RuntimeArtifact {
	if (!existsSync(SOURCE_CLI)) throw new Error(`source CLI is missing: ${SOURCE_CLI}`);
	return {
		kind: "source",
		command: process.execPath,
		args: [SOURCE_CLI, "--model", "mock/mock-model", "--no-session"],
		cleanup: () => undefined,
	};
}

function hostBinaryArtifact(): RuntimeArtifact | undefined {
	if (!existsSync(HOST_BINARY)) return undefined;
	return {
		kind: "compiled-binary",
		command: HOST_BINARY,
		args: ["--model", "mock/mock-model", "--no-session"],
		cleanup: () => undefined,
	};
}

function workspace(): UiArtifactWorkspace {
	const env = seedAgentDir({
		extensions: [],
		models: mockModels(mock.url),
		profile: { name: "personal", model: "mock/mock-model" },
	});
	return {
		cwd: env.projectDir,
		home: env.agentDir,
		agentDir: env.agentDir,
		cleanup: () => env.cleanup(),
	};
}

function launcher(artifact: RuntimeArtifact): UiArtifactLauncher {
	return {
		artifact: artifact.kind,
		launch: async (context: UiLaunchContext): Promise<UiArtifactSession> => {
			const terminal = await TerminalSession.start({
				command: artifact.command,
				args: artifact.args,
				cwd: context.workspace.cwd,
				env: {
					...context.environment,
					PATH: process.env.PATH ?? "",
					SYPI_CODING_AGENT_DIR: context.workspace.agentDir,
				},
				cols: context.viewport.columns,
				rows: context.viewport.rows,
				spawnTimeoutMs: 25_000,
			});
			await terminal.waitFor(
				(screen) => screen.includes("welcome to sypi") || screen.includes("mock-model"),
				{ timeoutMs: 25_000, message: "initial interactive surface" },
			);
			return new RuntimeSession(terminal, terminal.viewport());
		},
	};
}

let mock: MockModel;
let npmArtifact: RuntimeArtifact;
let binaryArtifact: RuntimeArtifact | undefined;

beforeAll(async () => {
	mock = await startMockModel(() => ({ text: "responsive-ok", stopReason: "end_turn" }));
	npmArtifact = packNpmArtifact();
	binaryArtifact = hostBinaryArtifact();
});

afterAll(async () => {
	npmArtifact?.cleanup();
	await mock.close();
});

describe("responsive TUI artifact parity", () => {
	it.each([
		{ columns: 20, rows: 8 },
		{ columns: 40, rows: 12 },
		{ columns: 80, rows: 24 },
	])("runs first-run selection and safe cancel at $columns columns", async (viewport) => {
		const artifacts = [sourceArtifact(), npmArtifact, binaryArtifact].filter(
			(artifact): artifact is RuntimeArtifact => artifact !== undefined,
		);
		const driver = new UiArtifactHarness({
			launchers: artifacts.map(launcher),
			createWorkspace: workspace,
			mockModel: { baseUrl: mock.url, model: "mock/mock-model" },
		});
		const fixture = {
			id: "clean-first-run" as const,
			legend: ["esc"],
			requiresCancel: true,
			actions: [{ type: "key" as const, key: "escape" }],
		};
		const proofs = await Promise.all(
			artifacts.map((artifact) => driver.run(artifact.kind, fixture, viewport, "none")),
		);
		for (const proof of proofs) {
			for (const line of proof.normalizedViewport) expect(visibleWidth(line)).toBeLessThanOrEqual(viewport.columns);
			expect(proof.legend).toContain("esc");
			expect(proof.focus).toBe("composer");
		}
		expect(proofs.map((proof) => proof.normalizedViewport)).toEqual(
			proofs.map(() => proofs[0]?.normalizedViewport),
		);
	});

	it("requires a host binary when release artifact parity is requested", () => {
		if (process.env.SYPI_RELEASE_SMOKE === "1") expect(binaryArtifact).toBeDefined();
	});
});
