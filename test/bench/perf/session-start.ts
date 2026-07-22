/**
 * test/bench/perf/session-start — per-heavy-ext session_start wall-time
 * (T-355/T-353's target): `subagents`, `permissions`, `profile`, `statusline`
 * are the four extensions with the heaviest sync `session_start` bodies
 * (seedRoster/seedRulesets/seedProfiles, plus statusline's full refresh).
 *
 * Loads each extension through its REAL `entry.ts` gate-before-import stub
 * (the same path Pi's host loader uses) against a FRESH temp
 * `PI_CODING_AGENT_DIR` per trial — a first-ever session, the worst case
 * T-355 targets (seeders write-if-absent, so a cold dir pays the full cost).
 *
 * A hand-rolled fake `pi`/`ctx` is used instead of `test/harness.ts`'s
 * `Harness`: `jardopi-statusline`'s session_start needs UI surface (theme,
 * setHeader/setFooter/setWorkingIndicator) the shared test harness does not
 * implement (it only covers what extension unit tests exercise), so this
 * module's fake is the superset all four extensions' session_start bodies
 * touch. `pi.exec` shells out for real (statusline's git status/diff calls) —
 * the temp dir is not a git repo, so those fail fast, same as a fresh
 * checkout would; that failure cost is real and part of the measurement.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import permissionsEntry from "../../../extensions/jardopi-permissions/entry.ts";
import profileEntry from "../../../extensions/jardopi-profile/entry.ts";
import statuslineEntry from "../../../extensions/jardopi-statusline/entry.ts";
import subagentsEntry from "../../../extensions/jardopi-subagents/entry.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

interface FakeWorld {
  readonly pi: ExtensionAPI;
  readonly ctx: ExtensionContext;
  emit(event: string): Promise<void>;
}

function execReal(
  command: string,
  args: readonly string[],
  options?: { signal?: AbortSignal; timeout?: number },
): Promise<{ stdout: string; stderr: string; code: number; killed: boolean }> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { signal: options?.signal, timeout: options?.timeout },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        resolve({ stdout, stderr, code, killed: error !== null && error.killed === true });
      },
    );
  });
}

/** A fake `pi` + `ctx` covering everything the four session_start bodies touch. */
function buildFakeWorld(home: string): FakeWorld {
  const handlers = new Map<string, Handler[]>();
  const fakeTui = { requestRender: (): void => {} };
  const fakeTheme = { name: "dark", fg: (_color: string, text: string): string => text };
  const fakeFooterData = {
    getGitBranch: (): string | null => null,
    getExtensionStatuses: (): ReadonlyMap<string, string> => new Map(),
    getAvailableProviderCount: (): number => 0,
    onBranchChange: (): (() => void) => () => {},
  };

  const piFake: Record<string, unknown> = {
    on: (event: string, handler: Handler): void => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    registerTool: (): void => {},
    registerCommand: (): void => {},
    registerShortcut: (): void => {},
    registerFlag: (): void => {},
    registerProvider: (): void => {},
    registerEntryRenderer: (): void => {},
    registerMessageRenderer: (): void => {},
    appendEntry: (): void => {},
    sendMessage: (): void => {},
    sendUserMessage: (): void => {},
    exec: execReal,
    events: { on: (): void => {}, emit: (): void => {} },
    getActiveTools: (): string[] => [],
    getAllTools: (): unknown[] => [],
    setActiveTools: (): void => {},
    getThinkingLevel: (): string => "off",
    setThinkingLevel: (): void => {},
    setSessionName: (): void => {},
    getSessionName: (): undefined => undefined,
    setLabel: (): void => {},
    getCommands: (): unknown[] => [],
  };

  const ctxFake: Record<string, unknown> = {
    cwd: home,
    hasUI: true,
    mode: "tui",
    signal: undefined,
    model: { provider: "anthropic", id: "claude-test", name: "Claude Test" },
    modelRegistry: { find: (): undefined => undefined, isUsingOAuth: (): boolean => false },
    isProjectTrusted: (): boolean => true,
    isIdle: (): boolean => true,
    hasPendingMessages: (): boolean => false,
    abort: (): void => {},
    shutdown: (): void => {},
    getContextUsage: (): { tokens: number; contextWindow: number; percent: number } => ({
      tokens: 0,
      contextWindow: 200_000,
      percent: 0,
    }),
    getSystemPrompt: (): string => "",
    compact: (): void => {},
    sessionManager: {
      getEntries: (): unknown[] => [],
      buildContextEntries: (): unknown[] => [],
      getBranch: (): unknown[] => [],
      getLeafId: (): undefined => undefined,
      getSessionFile: (): string => join(home, "session.jsonl"),
      getLabel: (): undefined => undefined,
      getHeader: (): { type: string; id: string; timestamp: string; cwd: string } => ({
        type: "session",
        id: "s",
        timestamp: new Date().toISOString(),
        cwd: home,
      }),
    },
    ui: {
      theme: fakeTheme,
      notify: (): void => {},
      setStatus: (): void => {},
      setWidget: (): void => {},
      setTitle: (): void => {},
      setEditorText: (): void => {},
      confirm: (): Promise<boolean> => Promise.resolve(true),
      select: (_title: string, options: readonly string[]): Promise<string | undefined> =>
        Promise.resolve(options[0]),
      input: (): Promise<string> => Promise.resolve(""),
      custom: (): Promise<undefined> => Promise.resolve(undefined),
      setWorkingIndicator: (): void => {},
      setWorkingMessage: (): void => {},
      setTheme: (): { success: boolean } => ({ success: true }),
      setHeader: (factory: ((tui: unknown, theme: unknown) => unknown) | undefined): void => {
        factory?.(fakeTui, fakeTheme);
      },
      setFooter: (
        factory: ((tui: unknown, theme: unknown, data: unknown) => unknown) | undefined,
      ): void => {
        factory?.(fakeTui, fakeTheme, fakeFooterData);
      },
    },
  };

  return {
    pi: piFake as unknown as ExtensionAPI,
    ctx: ctxFake as unknown as ExtensionContext,
    emit: async (event: string): Promise<void> => {
      for (const handler of handlers.get(event) ?? []) await handler({ type: event }, ctxFake);
    },
  };
}

interface ExtCase {
  readonly name: string;
  readonly factory: (pi: ExtensionAPI) => void | Promise<void>;
}

const EXT_CASES: readonly ExtCase[] = [
  { name: "jardopi-subagents", factory: subagentsEntry },
  { name: "jardopi-permissions", factory: permissionsEntry },
  { name: "jardopi-profile", factory: profileEntry },
  { name: "jardopi-statusline", factory: statuslineEntry },
];

interface ExtTiming {
  readonly loadMs: number;
  readonly sessionStartMs: number;
}

/** One cold-state trial: fresh temp PI_CODING_AGENT_DIR, load the entry stub, fire+drain session_start. */
async function trial(ext: ExtCase): Promise<ExtTiming> {
  const home = mkdtempSync(join(tmpdir(), "jardopi-perf-"));
  process.env["PI_CODING_AGENT_DIR"] = home;
  try {
    const world = buildFakeWorld(home);

    const t0 = performance.now();
    await ext.factory(world.pi);
    const loadMs = performance.now() - t0;

    const t1 = performance.now();
    await world.emit("session_start");
    const sessionStartMs = performance.now() - t1;

    // Drain session_shutdown so any interval the extension armed (statusline's
    // refresh tick, subagents' widget tick) is cleared before this trial's temp
    // dir is removed — otherwise a live timer would keep firing against a
    // vanished directory.
    await world.emit("session_shutdown");

    return { loadMs, sessionStartMs };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export interface ExtSampleSet {
  readonly load: number[];
  readonly sessionStart: number[];
}

/**
 * Run `n` cold-state trials per extension (each its own temp dir), discarding
 * `warmup` trials first (JIT/vitest module-cache warmup for the extension's
 * own `index.ts`, which is otherwise an outlier only on the very first call).
 */
export async function sessionStartSamples(
  n: number,
  warmup: number = 1,
): Promise<Map<string, ExtSampleSet>> {
  const out = new Map<string, ExtSampleSet>();
  for (const ext of EXT_CASES) {
    for (let i = 0; i < warmup; i += 1) await trial(ext);
    const load: number[] = [];
    const sessionStart: number[] = [];
    for (let i = 0; i < n; i += 1) {
      const t = await trial(ext);
      load.push(t.loadMs);
      sessionStart.push(t.sessionStartMs);
    }
    out.set(ext.name, { load, sessionStart });
  }
  return out;
}
