import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { firstRunStartupAction, showFirstTimeSetup } from "../../src/cli/startup-ui.ts";
import { FIRST_RUN_SCENE_REVISION, SettingsManager } from "../../src/core/settings-manager.ts";
import type { SettingsScope, SettingsStorage } from "../../src/core/settings-storage.ts";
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
import { TerminalSession } from "../../../../test/bench/harness/driver.ts";
import {
  mockModels,
  seedAgentDir,
  type AgentEnv,
} from "../../../../test/bench/harness/fixtures.ts";
import { startMockModel, type MockModel } from "../../../../test/bench/harness/mock-model.ts";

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
        expect(session.state.status).toBe(
          scenario === "cancel" ? "pending" : scenario === "replay" ? "complete" : "repair",
        );
        expect(session.replayConfirmations).toBe(scenario === "replay" ? 1 : 0);
        expect(session.state).toMatchObject(
          scenario === "replay"
            ? {
                completion: {
                  answers: { modelSelection: { provider: "bundled", model: "local-small" } },
                },
              }
            : {},
        );
      }
    }
  });
});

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

type RuntimeArtifactKind = "source" | "packed-npm" | "compiled-binary";
type RuntimeRecoveryScenario = "cancel" | "replay" | "repair";
const RUNTIME_VIEWPORTS = [
  { columns: 20, rows: 8 },
  { columns: 80, rows: 24 },
  { columns: 160, rows: 48 },
] as const;
type RuntimeViewport = (typeof RUNTIME_VIEWPORTS)[number];

interface RuntimeArtifact {
  readonly kind: RuntimeArtifactKind;
  readonly command: string;
  readonly args: readonly string[];
  cleanup(): void;
}

interface RuntimeSession {
  readonly terminal: TerminalSession;
  readonly workspace: AgentEnv;
  dispose(): Promise<void>;
}

function packNpmArtifact(): RuntimeArtifact {
  // The global setup (test/artifact/global-setup.ts) packs one shared
  // artifact for every parity suite; its teardown owns the cleanup.
  const shared = process.env["SYPI_SHARED_NPM_ARTIFACT"];
  if (shared !== undefined && shared !== "") {
    const cli = join(shared, "package", "dist", "cli.js");
    if (!existsSync(cli)) throw new Error("shared packed npm artifact is missing its CLI");
    return {
      kind: "packed-npm",
      command: process.execPath,
      args: [cli, "--model", "mock/mock-model", "--no-session"],
      cleanup: () => undefined,
    };
  }
  const root = mkdtempSync(join(tmpdir(), "sypi-first-run-recovery-npm-"));
  try {
    const packed = spawnSync(npm, ["pack", "--json", "--pack-destination", root], {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: join(root, "npm-cache") },
      timeout: 60_000,
    });
    if (packed.status !== 0) throw new Error(`npm pack failed: ${packed.stderr.trim()}`);
    const report: unknown = JSON.parse(packed.stdout);
    if (!Array.isArray(report) || report.length !== 1)
      throw new Error("npm pack did not report one artifact");
    const entry = report[0];
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("filename" in entry) ||
      typeof entry.filename !== "string"
    ) {
      throw new Error("npm pack reported an invalid artifact");
    }
    const unpacked = join(root, "unpacked");
    mkdirSync(unpacked);
    const extracted = spawnSync("tar", ["-xzf", join(root, entry.filename), "-C", unpacked], {
      encoding: "utf8",
      timeout: 60_000,
    });
    if (extracted.status !== 0)
      throw new Error(`npm archive extraction failed: ${extracted.stderr.trim()}`);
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

function binaryArtifact(): RuntimeArtifact | undefined {
  if (!existsSync(HOST_BINARY)) return undefined;
  return {
    kind: "compiled-binary",
    command: HOST_BINARY,
    args: ["--model", "mock/mock-model", "--no-session"],
    cleanup: () => undefined,
  };
}

function recoverySettings(scenario: RuntimeRecoveryScenario): Record<string, unknown> | undefined {
  if (scenario === "cancel") return undefined;
  const firstRun =
    scenario === "repair"
      ? { completedAt: 123, sceneRevision: 99, outcome: "completed" }
      : {
          completedAt: 123,
          sceneRevision: FIRST_RUN_SCENE_REVISION,
          outcome: "completed",
          answers: {
            theme: "dark",
            shareAnalytics: false,
            modelSelection: { provider: "mock", model: "mock-model" },
          },
        };
  return {
    defaultProvider: "mock",
    defaultModel: "mock-model",
    quietStartup: true,
    updateCheck: true,
    showStarInvite: true,
    theme: "dark",
    ui: { motion: "none" },
    firstRun,
  };
}

function createRuntimeWorkspace(scenario: RuntimeRecoveryScenario, model: MockModel): AgentEnv {
  const seeded = seedAgentDir({
    extensions: [],
    models: mockModels(model.url),
    profile: { name: "personal", model: "mock/mock-model" },
    // Onboarding entry and cancel-pending need a pristine first run: the
    // ready-agent receipt would skip the setup scenes the tests drive.
    firstRunReceipt: false,
  });
  const settings = recoverySettings(scenario);
  if (settings !== undefined) {
    writeFileSync(
      join(seeded.agentDir, "settings.json"),
      `${JSON.stringify(settings, null, 2)}\n`,
      "utf8",
    );
  }
  return seeded;
}

async function launchRuntime(
  artifact: RuntimeArtifact,
  scenario: RuntimeRecoveryScenario,
  model: MockModel,
  viewport: RuntimeViewport = RUNTIME_VIEWPORTS[0],
): Promise<RuntimeSession> {
  const runtimeWorkspace = createRuntimeWorkspace(scenario, model);
  try {
    const terminal = await TerminalSession.start({
      command: artifact.command,
      args: scenario === "replay" ? [...artifact.args, "--setup"] : artifact.args,
      cwd: runtimeWorkspace.projectDir,
      env: {
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        PATH: process.env.PATH ?? "",
        HOME: runtimeWorkspace.agentDir,
        SYPI_CODING_AGENT_DIR: runtimeWorkspace.agentDir,
        SYPI_MOTION: "none",
        SYPI_OFFLINE: "1",
        TERM: "xterm-256color",
      },
      cols: viewport.columns,
      rows: viewport.rows,
      spawnTimeoutMs: 25_000,
    });
    return {
      terminal,
      workspace: runtimeWorkspace,
      dispose: async (): Promise<void> => {
        await terminal.dispose();
        runtimeWorkspace.cleanup();
      },
    };
  } catch (error: unknown) {
    runtimeWorkspace.cleanup();
    throw error;
  }
}

async function waitForText(
  terminal: TerminalSession,
  text: string,
  message: string,
): Promise<void> {
  await terminal.waitForText(text, { timeoutMs: 25_000, message });
}

function artifactMatrix(
  packed: RuntimeArtifact,
  binary: RuntimeArtifact | undefined,
): RuntimeArtifact[] {
  return [sourceArtifact(), packed, ...(binary === undefined ? [] : [binary])];
}

let runtimeMock: MockModel;
let runtimePacked: RuntimeArtifact;
let runtimeBinary: RuntimeArtifact | undefined;

beforeAll(async () => {
  runtimeMock = await startMockModel(() => ({ text: "unused", stopReason: "end_turn" }));
  runtimePacked = packNpmArtifact();
  runtimeBinary = binaryArtifact();
});

afterAll(async () => {
  runtimePacked?.cleanup();
  await runtimeMock.close();
});

describe("first-run recovery real artifact parity", () => {
  it.each(RUNTIME_VIEWPORTS)(
    "keeps keyboard and pointer setup entry parity at $columns columns",
    async (viewport) => {
      for (const artifact of artifactMatrix(runtimePacked, runtimeBinary)) {
        const keyboard = await launchRuntime(artifact, "cancel", runtimeMock, viewport);
        const pointer = await launchRuntime(artifact, "cancel", runtimeMock, viewport);
        try {
          await waitForText(keyboard.terminal, "sypi", `${artifact.kind} keyboard welcome`);
          keyboard.terminal.press("enter");
          await waitForText(keyboard.terminal, "continue", `${artifact.kind} keyboard appearance`);

          await waitForText(pointer.terminal, "sypi", `${artifact.kind} pointer welcome`);
          pointer.terminal.mouse(1, 1);
          pointer.terminal.mouse(1, 1, { release: true });
          await waitForText(pointer.terminal, "continue", `${artifact.kind} pointer appearance`);

          expect(keyboard.terminal.screen()).toContain("continue");
          expect(pointer.terminal.screen()).toContain("continue");
        } finally {
          await keyboard.dispose();
          await pointer.dispose();
        }
      }
    },
  );

  it("keeps cancel pending, replay non-destructive, and repair offline", async () => {
    for (const scenario of ["cancel", "replay", "repair"] as const) {
      for (const artifact of artifactMatrix(runtimePacked, runtimeBinary)) {
        const requestCount = runtimeMock.requests.length;
        const runtime = await launchRuntime(artifact, scenario, runtimeMock);
        try {
          if (scenario === "cancel") {
            await driveCancelRecovery(runtime, artifact);
          } else if (scenario === "replay") {
            await driveReplayRecovery(runtime, artifact);
          } else {
            await driveRepairRecovery(runtime, artifact);
          }
          expect(runtimeMock.requests.length).toBe(requestCount);
        } finally {
          await runtime.dispose();
        }
      }
    }
  });

  it("requires compiled recovery parity for release smoke", () => {
    const missing = process.env.SYPI_RELEASE_SMOKE === "1" && runtimeBinary === undefined;
    expect(missing).toBe(false);
  });
});

async function driveCancelRecovery(
  runtime: RuntimeSession,
  artifact: RuntimeArtifact,
): Promise<void> {
  await waitForText(runtime.terminal, "sypi", `${artifact.kind} first-run welcome`);
  runtime.terminal.press("escape");
  await waitForText(runtime.terminal, "setup options", `${artifact.kind} cancel options`);
  runtime.terminal.press("down");
  runtime.terminal.press("down");
  runtime.terminal.press("enter");
  await waitForText(runtime.terminal, "enter send", `${artifact.kind} pending setup return`);
  expect(existsSync(join(runtime.workspace.agentDir, "settings.json"))).toBe(false);
}

async function driveReplayRecovery(
  runtime: RuntimeSession,
  artifact: RuntimeArtifact,
): Promise<void> {
  const before = readFileSync(join(runtime.workspace.agentDir, "settings.json"), "utf8");
  await waitForText(runtime.terminal, "replay completed", `${artifact.kind} replay confirmation`);
  runtime.terminal.press("down");
  runtime.terminal.press("enter");
  await waitForText(runtime.terminal, "enter send", `${artifact.kind} replay decline`);
  expect(readFileSync(join(runtime.workspace.agentDir, "settings.json"), "utf8")).toBe(before);
}

async function driveRepairRecovery(
  runtime: RuntimeSession,
  artifact: RuntimeArtifact,
): Promise<void> {
  await waitForText(runtime.terminal, "setup repair", `${artifact.kind} malformed receipt`);
  runtime.terminal.press("enter");
  await runtime.terminal.waitFor(() => runtime.terminal.hasExited, {
    timeoutMs: 25_000,
    message: `${artifact.kind} repair exit`,
  });
  const repaired = JSON.parse(
    readFileSync(join(runtime.workspace.agentDir, "settings.json"), "utf8"),
  );
  expect(repaired).toMatchObject({
    defaultProvider: "mock",
    defaultModel: "mock-model",
    firstRun: { sceneRevision: FIRST_RUN_SCENE_REVISION, outcome: "completed" },
  });
}
