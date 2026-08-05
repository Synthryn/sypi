import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { visibleWidth } from "@synthryn/sypi-tui";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
const VIEWPORTS = [
  { columns: 20, rows: 8 },
  { columns: 80, rows: 24 },
  { columns: 160, rows: 48 },
] as const;

type ArtifactKind = "source" | "packed-npm" | "compiled-binary";
type WorkspaceState = "complete" | "repair";

interface RuntimeArtifact {
  readonly kind: ArtifactKind;
  readonly command: string;
  readonly args: readonly string[];
  readonly cleanup: () => void;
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

function settings(state: WorkspaceState): Record<string, unknown> {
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
    theme: "dark",
    ui: { motion: "none" },
    firstRun: completed,
  };
}

function createWorkspace(state: WorkspaceState, model: MockModel): AgentEnv {
  const workspace = seedAgentDir({
    extensions: [],
    models: mockModels(model.url),
    profile: { name: "personal", model: "mock/mock-model" },
  });
  writeFileSync(
    join(workspace.agentDir, "settings.json"),
    `${JSON.stringify(settings(state), null, 2)}\n`,
    "utf8",
  );
  return workspace;
}

async function launch(
  artifact: RuntimeArtifact,
  viewport: { readonly columns: number; readonly rows: number },
  state: WorkspaceState,
  model: MockModel,
): Promise<LaunchedRuntime> {
  const workspace = createWorkspace(state, model);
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

async function withRuntime(
  artifact: RuntimeArtifact,
  viewport: { readonly columns: number; readonly rows: number },
  state: WorkspaceState,
  model: MockModel,
  run: (terminal: TerminalSession) => Promise<void>,
): Promise<void> {
  const runtime = await launch(artifact, viewport, state, model);
  try {
    await run(runtime.terminal);
  } finally {
    await runtime.dispose();
  }
}

function assertViewport(terminal: TerminalSession, columns: number): void {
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

async function renderedCell(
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

async function selectedCommandCell(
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

async function waitForText(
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
const PROFILE_BOARD_WAIT_MS = 90_000;

/**
 * Let the rendered frame finish any follow-up work before the next input, so a
 * click or Escape never lands on a mid-frame board (real-PTY artifacts drop
 * inputs during render churn under load). Bounded and non-fatal: a live
 * statusline may never settle, and the interaction proceeds anyway.
 */
async function settleBoard(terminal: TerminalSession, label: string): Promise<void> {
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
async function stabilizeFrame(terminal: TerminalSession, label: string): Promise<void> {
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

function artifactMatrix(
  npmArtifact: RuntimeArtifact,
  binaryArtifact: RuntimeArtifact | undefined,
): RuntimeArtifact[] {
  const artifacts = [sourceArtifact(), npmArtifact];
  if (binaryArtifact !== undefined) artifacts.push(binaryArtifact);
  return artifacts;
}

function repairPrompt(columns: number): string {
  return columns <= 20 ? "exit" : "repair settings and exit";
}

/**
 * Wait until no slash palette is open. The composer legend switches to
 * "tab choose" whenever a palette (autocomplete) is showing, so its absence is
 * the only reliable close signal — "input active" stays visible while the
 * palette is open, because the composer keeps focus for filtering.
 */
async function waitForPaletteClosed(
  terminal: TerminalSession,
  label: string,
  timeoutMs = 15_000,
): Promise<void> {
  await terminal.waitFor((screen) => !screen.toLowerCase().includes("tab choose"), {
    timeoutMs,
    intervalMs: 50,
    message: `${label} palette closed`,
  });
}

async function openSettingsPalette(terminal: TerminalSession, label: string): Promise<void> {
  // Typing into an already-open palette doubles the slash draft: a delayed
  // Escape close leaves "/settings" in the composer, the retype's leading "/"
  // folds into the pending ESC as a dropped meta key, and the filter stops
  // matching ("/settings" + "settings" = "/settingssettings"). Wait for the
  // palette to be provably gone first so the Escape close is never in flight
  // when this open lands.
  await waitForPaletteClosed(terminal, `${label} composer ready`);
  terminal.type("/settings");
  await waitForText(terminal, "→ settings", label);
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
async function clickUntil(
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

let mock: MockModel;
let npmArtifact: RuntimeArtifact;
let binaryArtifact: RuntimeArtifact | undefined;

beforeAll(async () => {
  mock = await startMockModel(() => ({
    text: "trace-42",
    firstTextDeltaDelayMs: 650,
    stopReason: "end_turn",
  }));
  npmArtifact = packNpmArtifact();
  binaryArtifact = hostBinaryArtifact();
});

afterAll(async () => {
  npmArtifact?.cleanup();
  await mock.close();
});

describe("responsive TUI real artifact parity", { timeout: 180_000 }, () => {
  it.each(VIEWPORTS)(
    "shows actionable receipt repair in real artifacts at $columns columns",
    async (viewport) => {
      for (const artifact of artifactMatrix(npmArtifact, binaryArtifact)) {
        await withRuntime(artifact, viewport, "repair", mock, async (terminal) => {
          await waitForText(
            terminal,
            repairPrompt(viewport.columns),
            `${artifact.kind} receipt repair`,
          );
          expect(terminal.screen()).toContain(repairPrompt(viewport.columns));
          assertViewport(terminal, viewport.columns);
          terminal.press("enter");
          await terminal.waitFor(() => terminal.hasExited, {
            timeoutMs: 25_000,
            message: `${artifact.kind} receipt repair exit`,
          });
        });
      }
    },
  );

  it.each(VIEWPORTS)(
    "drives current home, command palette, settings board, and local Escape at $columns columns",
    async (viewport) => {
      for (const artifact of artifactMatrix(npmArtifact, binaryArtifact)) {
        await withRuntime(artifact, viewport, "complete", mock, async (terminal) => {
          await waitForText(terminal, "input active", `${artifact.kind} composer`);
          await waitForText(terminal, "type a request", `${artifact.kind} home surface`);
          await openSettingsPalette(terminal, `${artifact.kind} slash palette`);
          await waitForText(terminal, "tab choose", `${artifact.kind} slash palette legend`);
          assertViewport(terminal, viewport.columns);
          await stabilizeFrame(terminal, `${artifact.kind} pointer-selected palette`);
          await clickUntil(
            terminal,
            () => selectedCommandCell(terminal, "settings"),
            "profiles",
            `${artifact.kind} pointer-selected settings board`,
          );
          terminal.press("escape");
          await waitForText(terminal, "type a request", `${artifact.kind} settings cancel`);
          await openSettingsPalette(terminal, `${artifact.kind} reopened slash palette`);
          await waitForText(terminal, "tab choose", `${artifact.kind} reopened slash palette`);
          terminal.press("escape");
          await waitForText(terminal, "enter send", `${artifact.kind} palette cancel`);
          terminal.press("escape");
          terminal.press("escape");
          await waitForText(terminal, "input active", `${artifact.kind} escape remains local`);
          expect(terminal.screen().toLowerCase()).not.toContain("no entries in session");
          assertViewport(terminal, viewport.columns);
        });
      }
    },
  );

  it.each(VIEWPORTS)(
    "keeps keyboard and pointer Settings routes equivalent in real artifacts at $columns columns",
    async (viewport) => {
      for (const artifact of artifactMatrix(npmArtifact, binaryArtifact)) {
        await withRuntime(artifact, viewport, "complete", mock, async (terminal) => {
          await waitForText(
            terminal,
            "input active",
            `${artifact.kind} settings keyboard composer`,
          );
          await openSettingsPalette(terminal, `${artifact.kind} settings keyboard palette`);
          terminal.press("tab");
          terminal.press("enter");
          await waitForText(terminal, "profiles", `${artifact.kind} settings keyboard workspace`);
          expect(terminal.screen().toLowerCase()).toContain("profiles");
          assertViewport(terminal, viewport.columns);
          terminal.press("escape");
          await waitForText(
            terminal,
            "type a request",
            `${artifact.kind} settings keyboard cancel`,
          );

          await openSettingsPalette(terminal, `${artifact.kind} settings pointer palette`);
          await stabilizeFrame(terminal, `${artifact.kind} settings pointer palette`);
          await clickUntil(
            terminal,
            () => selectedCommandCell(terminal, "settings"),
            "profiles",
            `${artifact.kind} settings pointer workspace`,
          );
          assertViewport(terminal, viewport.columns);
          terminal.press("escape");
          await waitForText(terminal, "type a request", `${artifact.kind} settings pointer cancel`);
        });
      }
    },
  );

  it("keeps 20-column Settings palette pointer fallbacks local in real artifacts", async () => {
    const viewport = { columns: 20, rows: 8 } as const;
    for (const artifact of artifactMatrix(npmArtifact, binaryArtifact)) {
      await withRuntime(artifact, viewport, "complete", mock, async (terminal) => {
        await waitForText(terminal, "input active", `${artifact.kind} pointer fallback composer`);
        await openSettingsPalette(terminal, `${artifact.kind} pointer fallback palette`);
        await stabilizeFrame(terminal, `${artifact.kind} pointer fallback palette`);
        const settingsCell = await selectedCommandCell(terminal, "settings");
        terminal.send(`\x1b[<32;${settingsCell.column};${settingsCell.row}M`);
        terminal.send(`\x1b[<64;${settingsCell.column};${settingsCell.row}M`);
        terminal.send(`\x1b[<4;${settingsCell.column};${settingsCell.row}M`);
        terminal.send(`\x1b[<4;${settingsCell.column};${settingsCell.row}m`);
        await waitForText(terminal, "→ settings", `${artifact.kind} shift-click selection escape`);

        await clickUntil(
          terminal,
          () => selectedCommandCell(terminal, "settings"),
          "profiles",
          `${artifact.kind} pointer fallback settings board`,
        );
        expect(terminal.screen().toLowerCase()).toContain("profiles");
        terminal.resize(80, 24);
        await waitForText(terminal, "profiles", `${artifact.kind} expanded settings board`);
        assertViewport(terminal, 80);
        terminal.resize(20, 8);
        await waitForText(terminal, "profiles", `${artifact.kind} restored settings board`);
        assertViewport(terminal, 20);
        terminal.press("escape");
        await waitForText(terminal, "input active", `${artifact.kind} pointer fallback cancel`);
      });
    }
  });

  it("keeps palette, picker, abort, and repeated Escape isolated at 20 columns", async () => {
    const viewport = { columns: 20, rows: 8 } as const;
    for (const artifact of artifactMatrix(npmArtifact, binaryArtifact)) {
      const requestCount = mock.requests.length;
      await withRuntime(artifact, viewport, "complete", mock, async (terminal) => {
        await waitForText(terminal, "input active", `${artifact.kind} cancellation composer`);
        await openSettingsPalette(terminal, `${artifact.kind} palette open`);
        terminal.press("escape");
        await waitForText(terminal, "input active", `${artifact.kind} palette cancel`);

        await openSettingsPalette(terminal, `${artifact.kind} picker palette`);
        await stabilizeFrame(terminal, `${artifact.kind} picker palette`);
        await clickUntil(
          terminal,
          () => selectedCommandCell(terminal, "settings"),
          "profiles",
          `${artifact.kind} picker open`,
        );
        terminal.press("escape");
        // The settings board hides the home surface; its return is the only
        // proof the board closed before the abort run types into the composer.
        await waitForText(terminal, "type a request", `${artifact.kind} picker cancel`);

        terminal.run("abort proof");
        await waitForText(terminal, "working", `${artifact.kind} live operation`);
        // agent_start (which renders the working footer) precedes the first
        // transport POST, so an abort right after "working" can cancel a
        // request that never left the process and prove nothing. Settle on
        // the mock having recorded the request: the mock holds its first
        // text delta for 650ms, so the stream is still live here and the
        // escape below aborts a real in-flight request.
        await vi.waitFor(
          () => {
            expect(mock.requests.length).toBeGreaterThan(requestCount);
          },
          { timeout: 25_000, interval: 50 },
        );
        terminal.press("escape");
        await waitForText(terminal, "input active", `${artifact.kind} live abort`);

        terminal.press("escape");
        terminal.press("escape");
        await waitForText(
          terminal,
          "input active",
          `${artifact.kind} repeated escape remains local`,
        );
        expect(terminal.screen().toLowerCase()).not.toContain("no entries in session");
        assertViewport(terminal, viewport.columns);
      });
      expect(mock.requests.length).toBeGreaterThan(requestCount);
    }
  });

  it.each(VIEWPORTS)(
    "renders streamed transcript and active footer in real artifacts at $columns columns",
    async (viewport) => {
      for (const artifact of artifactMatrix(npmArtifact, binaryArtifact)) {
        const requestCount = mock.requests.length;
        await withRuntime(artifact, viewport, "complete", mock, async (terminal) => {
          await waitForText(terminal, "input active", `${artifact.kind} streaming composer`);
          terminal.run("stream proof");
          await waitForText(terminal, "working", `${artifact.kind} active footer`);
          await waitForText(terminal, "esc cancel", `${artifact.kind} safe stream cancel`);
          assertViewport(terminal, viewport.columns);
          await waitForText(terminal, "trace-42", `${artifact.kind} streamed transcript`);
          assertViewport(terminal, viewport.columns);
          expect(terminal.bytes()).toContain("trace-42");
        });
        expect(mock.requests.length).toBeGreaterThan(requestCount);
      }
    },
  );

  it.each(VIEWPORTS)(
    "opens the profile board through Settings pointer regions in real artifacts at $columns columns",
    async (viewport) => {
      const wide = viewport.columns >= 80;
      // The Profiles category pane renders the profile workspace directly, so
      // the workspace hints and board titles anchor each step (width-aware:
      // hints and titles truncate at 20 columns).
      const pickerHint = wide ? "enter or click open" : "enter or clic";
      const editorHint = wide ? "enter or click choose" : "profile ·";
      const settingsReturn = wide ? "settings · profiles" : "settings · cat";
      for (const artifact of artifactMatrix(npmArtifact, binaryArtifact)) {
        await withRuntime(artifact, viewport, "complete", mock, async (terminal) => {
          await waitForText(terminal, "input active", `${artifact.kind} profile route composer`);
          await openSettingsPalette(terminal, `${artifact.kind} profile route palette`);
          await stabilizeFrame(terminal, `${artifact.kind} profile route palette`);
          await clickUntil(
            terminal,
            () => selectedCommandCell(terminal, "settings"),
            "profiles",
            `${artifact.kind} profile route board`,
          );
          // The board header and the active category both read "Profiles"; the
          // board title truncates to the categories breadcrumb at 20 columns,
          // so the case-insensitive match is the stable anchor at every width.
          expect(terminal.screen().toLowerCase()).toContain("profiles");
          // The Profiles category is active by default; selecting it moves focus
          // into the settings pane at every viewport. Wait for the settings hint
          // so the re-render has settled before locating the profile row.
          await stabilizeFrame(terminal, `${artifact.kind} profile route category`);
          await clickUntil(
            terminal,
            () => renderedCell(terminal, "→ profiles"),
            wide ? "tab or left" : "tab/left",
            `${artifact.kind} profile route pane`,
            PROFILE_BOARD_WAIT_MS,
          );
          await settleBoard(terminal, `${artifact.kind} profile route pane`);
          // The active profile row opens the profile editor through its
          // pointer region; the picker hint confirms the pane is focused.
          await waitForText(
            terminal,
            pickerHint,
            `${artifact.kind} profile route workspace`,
            PROFILE_BOARD_WAIT_MS,
          );
          await settleBoard(terminal, `${artifact.kind} profile route workspace`);
          // The picker lists profiles alphabetically; at 20 columns the narrow
          // board shows only the first row (economy), so the pointer target is
          // that visible profile instead of the below-the-fold active one.
          await clickUntil(
            terminal,
            () => (wide ? renderedCell(terminal, "→ personal") : renderedCell(terminal, "economy")),
            editorHint,
            `${artifact.kind} profile route editor`,
            PROFILE_BOARD_WAIT_MS,
          );
          assertViewport(terminal, viewport.columns);
          await settleBoard(terminal, `${artifact.kind} profile route editor`);
          terminal.press("escape");
          await waitForText(
            terminal,
            pickerHint,
            `${artifact.kind} profile route picker return`,
            PROFILE_BOARD_WAIT_MS,
          );
          await settleBoard(terminal, `${artifact.kind} profile route picker return`);
          terminal.press("escape");
          await waitForText(
            terminal,
            settingsReturn,
            `${artifact.kind} profile route return`,
            PROFILE_BOARD_WAIT_MS,
          );
          await settleBoard(terminal, `${artifact.kind} profile route return`);
          terminal.press("escape");
          await waitForText(terminal, "input active", `${artifact.kind} profile route restore`);
          assertViewport(terminal, viewport.columns);
        });
      }
    },
  );

  it.skipIf(process.env.SYPI_RELEASE_SMOKE !== "1")(
    "requires a host binary when release artifact parity is requested",
    () => {
      expect(binaryArtifact).toBeDefined();
    },
  );
});
