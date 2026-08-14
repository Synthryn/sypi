/**
 * Shared harness for the responsive-TUI real-artifact parity suites
 * (responsive-tui*.test.ts). The parity matrix is one suite by nature —
 * every group boots the same artifacts through the same PTY choreography —
 * but a single file serializes ~90s of real-PTY work onto one vitest
 * worker and dominates the gate lane's critical path, so the groups run
 * as separate files sharing this harness. Launch, wait, and pointer
 * helpers live here verbatim; each file boots its own mock model and
 * artifact matrix through bootArtifacts() so file isolation is unchanged.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { visibleWidth } from "@synthryn/sypi-tui";
import type { MotionLevel } from "../../src/core/tui/motion.ts";
import { expect } from "vitest";
import { TerminalSession } from "../../../../test/bench/harness/driver.ts";
import {
  mockModels,
  seedAgentDir,
  type AgentEnv,
} from "../../../../test/bench/harness/fixtures.ts";
import { startMockModel, type MockModel } from "../../../../test/bench/harness/mock-model.ts";

const HERE = new URL(".", import.meta.url);
const PACKAGE_ROOT = fileURLToPath(new URL("../..", HERE));
const SOURCE_CLI = join(PACKAGE_ROOT, "dist", "cli.js");
const REPOSITORY_NODE_MODULES = join(PACKAGE_ROOT, "..", "..", "node_modules");
const HOST_BINARY_CANDIDATES = [
  join(PACKAGE_ROOT, "dist", `sypi${process.platform === "win32" ? ".exe" : ""}`),
  join(
    PACKAGE_ROOT,
    "dist",
    `sypi-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`,
  ),
] as const;
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
export const VIEWPORTS = [
  { columns: 20, rows: 8 },
  { columns: 80, rows: 24 },
  { columns: 160, rows: 48 },
] as const;

export type ArtifactKind = "source" | "packed-npm" | "compiled-binary";
export type WorkspaceState = "complete" | "repair";

export interface RuntimeArtifact {
  readonly kind: ArtifactKind;
  readonly command: string;
  readonly args: readonly string[];
  readonly cleanup: () => void;
}

export interface RuntimeOptions {
  readonly motion: MotionLevel;
  readonly noColor: boolean;
}

interface LaunchedRuntime {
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
    const archive = join(root, entry.filename);
    const unpacked = join(root, "unpacked");
    mkdirSync(unpacked);
    const extracted = spawnSync("tar", ["-xzf", archive, "-C", unpacked], {
      encoding: "utf8",
      timeout: 60_000,
    });
    if (extracted.status !== 0)
      throw new Error(`npm archive extraction failed: ${extracted.stderr.trim()}`);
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
  const binary = HOST_BINARY_CANDIDATES.find(existsSync);
  if (binary === undefined) return undefined;
  return {
    kind: "compiled-binary",
    command: binary,
    args: ["--model", "mock/mock-model", "--no-session"],
    cleanup: () => undefined,
  };
}

function settings(state: WorkspaceState, motion: MotionLevel): Record<string, unknown> {
  const completed = {
    completedAt: 0,
    sceneRevision: state === "complete" ? 1 : 99,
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
    ui: { motion },
    firstRun: completed,
  };
}

function createWorkspace(
  state: WorkspaceState,
  model: MockModel,
  motion: MotionLevel = "none",
): AgentEnv {
  const workspace = seedAgentDir({
    extensions: [],
    models: mockModels(model.url),
    profile: { name: "personal", model: "mock/mock-model" },
  });
  writeFileSync(
    join(workspace.agentDir, "settings.json"),
    `${JSON.stringify(settings(state, motion), null, 2)}\n`,
    "utf8",
  );
  return workspace;
}

async function launch(
  artifact: RuntimeArtifact,
  viewport: { readonly columns: number; readonly rows: number },
  state: WorkspaceState,
  model: MockModel,
  options: RuntimeOptions,
): Promise<LaunchedRuntime> {
  const workspace = createWorkspace(state, model, options.motion);
  try {
    const terminal = await TerminalSession.start({
      command: artifact.command,
      args: artifact.args,
      cwd: workspace.projectDir,
      env: {
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        PATH: process.env.PATH ?? "",
        HOME: workspace.agentDir,
        SYPI_CODING_AGENT_DIR: workspace.agentDir,
        SYPI_MOTION: options.motion,
        SYPI_OFFLINE: "1",
        TERM: "xterm-256color",
        ...(options.noColor ? { NO_COLOR: "1" } : {}),
      },
      cols: viewport.columns,
      rows: viewport.rows,
      spawnTimeoutMs: 25_000,
    });
    return {
      terminal,
      workspace,
      dispose: async (): Promise<void> => {
        await terminal.dispose();
        workspace.cleanup();
      },
    };
  } catch (error: unknown) {
    workspace.cleanup();
    throw error;
  }
}

export async function withRuntime(
  artifact: RuntimeArtifact,
  viewport: { readonly columns: number; readonly rows: number },
  state: WorkspaceState,
  model: MockModel,
  run: (terminal: TerminalSession) => Promise<void>,
  options: RuntimeOptions = { motion: "none", noColor: false },
): Promise<void> {
  const runtime = await launch(artifact, viewport, state, model, options);
  try {
    await run(runtime.terminal);
  } finally {
    await runtime.dispose();
  }
}

export function assertViewport(terminal: TerminalSession, columns: number): void {
  for (const line of terminal.viewport()) expect(visibleWidth(line)).toBeLessThanOrEqual(columns);
}

/**
 * Settle-then-locate a pointer cell with bounded retry. A cell located from a
 * stale frame can vanish or shift by the time the caller acts on it (the app
 * re-renders mid-interaction under load), so drain the emulator and re-read
 * the grid before giving up. Bounded and non-fatal: the caller's own timeout
 * still governs the interaction, and the last error surfaces as-is.
 */
async function locateCell(
  terminal: TerminalSession,
  locate: () => { readonly column: number; readonly row: number },
  label: string,
  timeoutMs = 5_000,
): Promise<{ readonly column: number; readonly row: number }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return locate();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      // Drain the emulator and give the frame a bounded window to settle
      // before re-reading the grid (mirrors clickUntil's re-locate loop).
      await terminal
        .waitFor(() => false, { timeoutMs: 200, intervalMs: 100, message: `${label} settle` })
        .catch(() => undefined);
    }
  }
}

export async function renderedCell(
  terminal: TerminalSession,
  text: string,
  label = `rendered text ${text}`,
): Promise<{ readonly column: number; readonly row: number }> {
  const needle = text.toLowerCase();
  return locateCell(
    terminal,
    () => {
      for (const [index, line] of terminal.viewport().entries()) {
        const column = line.toLowerCase().indexOf(needle);
        if (column >= 0) return { column: column + 1, row: index + 1 };
      }
      throw new Error(`rendered text is missing: ${text}\n${terminal.screen()}`);
    },
    label,
  );
}

export async function selectedTextCell(
  terminal: TerminalSession,
  text: string,
  label = `selected rendered text ${text}`,
): Promise<{ readonly column: number; readonly row: number }> {
  const needle = text.toLowerCase();
  return locateCell(
    terminal,
    () => {
      for (const [index, line] of terminal.viewport().entries()) {
        const lower = line.toLowerCase();
        const column = lower.indexOf(needle);
        if (column >= 0 && lower.includes("→")) return { column: column + 1, row: index + 1 };
      }
      throw new Error(`selected rendered text is missing: ${text}\n${terminal.screen()}`);
    },
    label,
  );
}

export async function selectedCommandCell(
  terminal: TerminalSession,
  command: string,
  label = `selected command ${command}`,
): Promise<{ readonly column: number; readonly row: number }> {
  const marker = `→ ${command}`;
  const needle = marker.toLowerCase();
  return locateCell(
    terminal,
    () => {
      for (const [index, line] of terminal.viewport().entries()) {
        const column = line.toLowerCase().indexOf(needle);
        if (column >= 0) return { column: column + 3, row: index + 1 };
      }
      throw new Error(`selected command is missing: ${command}\n${terminal.screen()}`);
    },
    label,
  );
}

export async function waitForText(
  terminal: TerminalSession,
  text: string,
  label: string,
  timeoutMs = 25_000,
): Promise<void> {
  const needle = text.toLowerCase();
  await terminal.waitFor((screen) => screen.toLowerCase().includes(needle), {
    timeoutMs,
    message: label,
  });
}

// Profile-board navigation re-renders the whole settings board per step; under
// concurrent gate load a real-PTY artifact can exceed the 25s default. This is
// an execution-budget raise only — the predicate must still become true.
export const PROFILE_BOARD_WAIT_MS = 90_000;

/**
 * Let the rendered frame finish any follow-up work before the next input, so a
 * click or Escape never lands on a mid-frame board (real-PTY artifacts drop
 * inputs during render churn under load). Bounded and non-fatal: a live
 * statusline may never settle, and the interaction proceeds anyway.
 */
export async function settleBoard(terminal: TerminalSession, label: string): Promise<void> {
  let last: string | undefined;
  try {
    await terminal.waitFor(
      (screen) => {
        if (last === screen) return true;
        last = screen;
        return false;
      },
      { timeoutMs: 4_000, intervalMs: 120, message: `${label} settle` },
    );
  } catch {
    // Screen keeps updating; proceed with the interaction.
  }
}

/**
 * Wait for the frame to stop changing before a palette pointer interaction.
 * Under load, startup extension churn (footer swaps, diagnostic surfaces)
 * re-layouts the frame while the harness is mid-interaction, which both clears
 * the palette's hit regions for a throttled render window and shifts its rows
 * between the harness's screen read and the click. Two consecutive identical
 * frames mean the churn has settled; the caller re-locates the target after
 * this returns so the click lands on the settled layout. Bounded and
 * non-fatal: a live statusline may never settle, and the interaction proceeds
 * anyway.
 */
export async function stabilizeFrame(terminal: TerminalSession, label: string): Promise<void> {
  let last: string | undefined;
  try {
    await terminal.waitFor(
      (screen) => {
        if (last === screen) return true;
        last = screen;
        return false;
      },
      { timeoutMs: 15_000, intervalMs: 120, message: `${label} frame stabilize` },
    );
  } catch {
    // Screen keeps updating; proceed with the interaction.
  }
}

export function artifactMatrix(
  npmArtifact: RuntimeArtifact,
  binaryArtifact: RuntimeArtifact | undefined,
): RuntimeArtifact[] {
  const artifacts = [sourceArtifact(), npmArtifact];
  if (binaryArtifact !== undefined) artifacts.push(binaryArtifact);
  return artifacts;
}

export function repairPrompt(columns: number): string {
  return columns <= 20 ? "exit" : "repair settings and exit";
}

/**
 * Wait until no slash palette is open. The composer legend switches to
 * "tab/click choose" whenever a palette (autocomplete) is showing, so its absence is
 * the only reliable close signal — the composer keeps focus while the palette
 * is open for filtering.
 */
export async function waitForPaletteClosed(
  terminal: TerminalSession,
  label: string,
  timeoutMs = 15_000,
): Promise<void> {
  await terminal.waitFor((screen) => !screen.toLowerCase().includes("tab/click choose"), {
    timeoutMs,
    intervalMs: 50,
    message: `${label} palette closed`,
  });
}

export async function openSettingsPalette(terminal: TerminalSession, label: string): Promise<void> {
  const hasSelectedSettings = (): boolean => terminal.screen().toLowerCase().includes("→ settings");
  if (hasSelectedSettings()) {
    await stabilizeFrame(terminal, label);
    if (hasSelectedSettings()) return;
  }

  // A surface teardown right after the palette closes can drop keystrokes:
  // a dropped ctrl+u doubles the draft and empties the filter, and a dropped
  // retype leaves the composer without a palette. Settle the frame first,
  // then require the selected row to survive stabilization. Re-clear-and-retype
  // once if startup churn closes the palette while preserving its draft.
  await settleBoard(terminal, `${label} composer settle`);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    terminal.send("\x15");
    terminal.type("/settings");
    try {
      await terminal.waitFor((screen) => screen.toLowerCase().includes("→ settings"), {
        timeoutMs: attempt === 0 ? 3_000 : 25_000,
        intervalMs: 50,
        message: label,
      });
      await stabilizeFrame(terminal, label);
      if (hasSelectedSettings()) return;
    } catch (error) {
      if (attempt === 1) throw error;
    }
  }
  throw new Error(`settings palette did not survive frame stabilization\n${terminal.screen()}`);
}

export function assertPaletteAboveComposer(terminal: TerminalSession, label: string): void {
  const lines = terminal.viewport();
  const top = lines.findIndex(
    (line) => line.includes("command palette") || line.includes("commands"),
  );
  const bottom = lines.findIndex((line, index) => index > top && line.includes("╰"));
  const draft = lines.findIndex((line) => line.includes("│ /settings"));

  expect(top, `${label}: palette top frame`).toBeGreaterThanOrEqual(0);
  expect(bottom, `${label}: palette bottom frame`).toBeGreaterThan(top);
  expect(draft, `${label}: composer draft`).toBeGreaterThan(bottom);
}

function click(
  terminal: TerminalSession,
  cell: { readonly column: number; readonly row: number },
): void {
  terminal.mouse(cell.column, cell.row);
  terminal.mouse(cell.column, cell.row, { release: true });
}

/**
 * Click a pointer target and prove the outcome. Startup extension churn can
 * re-layout the frame between the harness's cell read and the click's
 * processing (the palette row drifts by a couple of rows), so a single click
 * can land on empty space; re-locate and retry until the expected surface
 * actually appears. A missed click is side-effect free (no region hit), so
 * the retry is safe. Bounded: two quick retries, then the real timeout.
 */
export async function clickUntil(
  terminal: TerminalSession,
  locate: () =>
    | { readonly column: number; readonly row: number }
    | Promise<{ readonly column: number; readonly row: number }>,
  expected: string,
  label: string,
  timeoutMs = 25_000,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const cell = await locate();
    click(terminal, cell);
    try {
      await terminal.waitFor((screen) => screen.toLowerCase().includes(expected), {
        timeoutMs: attempt === 2 ? timeoutMs : 1_500,
        intervalMs: 50,
        message: label,
      });
      return;
    } catch (error: unknown) {
      if (attempt === 2) throw error;
      // The click missed a settling frame; the palette stays open, so
      // re-locate against the settled layout and try again.
    }
  }
}

/** Click a settled pointer target exactly once; parity tests use this to prove hit testing. */
export async function clickOnce(
  terminal: TerminalSession,
  locate: () =>
    | { readonly column: number; readonly row: number }
    | Promise<{ readonly column: number; readonly row: number }>,
  expected: string,
  label: string,
  timeoutMs = 25_000,
): Promise<void> {
  const cell = await locate();
  click(terminal, cell);
  await terminal.waitFor((screen) => screen.toLowerCase().includes(expected), {
    timeoutMs,
    intervalMs: 50,
    message: label,
  });
}

export interface ArtifactFixture {
  readonly mock: MockModel;
  readonly npmArtifact: RuntimeArtifact;
  readonly binaryArtifact: RuntimeArtifact | undefined;
  close(): Promise<void>;
}

/**
 * Per-file boot of the parity fixture: the mock model stream every suite
 * scripts against, plus the artifact matrix. Each split file boots its own
 * copy in beforeAll, so no state crosses file boundaries.
 */
export async function bootArtifacts(): Promise<ArtifactFixture> {
  const mock = await startMockModel((body) => {
    const streamingProof = JSON.stringify(body).includes("streaming proof");
    return {
      text: "trace-42",
      firstTextDeltaDelayMs: streamingProof ? 100 : 650,
      stream: streamingProof ? { textChunks: ["trace-", "42"], paceMs: 1_500 } : undefined,
      stopReason: "end_turn",
    };
  });
  let npmArtifact: RuntimeArtifact;
  try {
    npmArtifact = packNpmArtifact();
  } catch (error: unknown) {
    // A failed pack must not leak the already-listening mock server into the
    // worker; afterAll never sees a fixture when beforeAll throws.
    await mock.close();
    throw error;
  }
  const binaryArtifact = hostBinaryArtifact();
  return {
    mock,
    npmArtifact,
    binaryArtifact,
    close: async (): Promise<void> => {
      npmArtifact.cleanup();
      await mock.close();
    },
  };
}

export { hostBinaryArtifact, TerminalSession };
export type { MockModel };
