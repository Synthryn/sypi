import { visibleWidth } from "@synthryn/sypi-tui";
import type { MotionLevel } from "../../src/core/tui/motion.ts";
import { stripAnsi } from "../../src/utils/ansi.ts";

export const UI_ARTIFACT_KINDS = ["source", "packed-npm", "compiled-binary"] as const;

export type UiArtifactKind = (typeof UI_ARTIFACT_KINDS)[number];

export interface UiViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface UiPointerEvent {
  readonly column: number;
  readonly row: number;
  readonly button?: 0 | 1 | 2;
  readonly release?: boolean;
}

export type UiFixtureAction =
  | { readonly type: "key"; readonly key: string }
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "pointer";
      readonly column: number;
      readonly row: number;
      readonly button?: 0 | 1 | 2;
    }
  | { readonly type: "resize"; readonly viewport: UiViewport }
  | { readonly type: "advance"; readonly milliseconds: number };

export type UiFixtureId =
  | "clean-first-run"
  | "configured-idle"
  | "streaming"
  | "settled-tool-result"
  | "failed-tool"
  | "board"
  | "picker-search"
  | "pointer-focus"
  | "cancel"
  | "resize"
  | "teardown";

export interface UiArtifactFixture {
  readonly id: UiFixtureId;
  readonly actions?: readonly UiFixtureAction[];
  readonly legend: readonly string[];
  readonly requiresCancel?: boolean;
  readonly requiresTeardown?: boolean;
}

export interface UiMockModel {
  readonly baseUrl: string;
  readonly model: string;
}

export interface UiArtifactWorkspace {
  readonly cwd: string;
  readonly home: string;
  readonly agentDir: string;
  cleanup(): Promise<void> | void;
}

export interface UiArtifactObservation {
  readonly viewport: readonly string[];
  readonly terminalWrites: string;
  readonly cursor: { readonly column: number; readonly row: number; readonly visible: boolean };
  readonly focus: string | undefined;
  readonly legend: readonly string[];
  readonly cancelled: boolean;
}

export interface UiArtifactSession {
  key(key: string): Promise<void> | void;
  text(text: string): Promise<void> | void;
  pointer(event: UiPointerEvent): Promise<void> | void;
  resize(viewport: UiViewport): Promise<void> | void;
  observe(): UiArtifactObservation;
  quiesce(): Promise<void>;
  dispose(): Promise<void>;
}

export interface UiLaunchContext {
  readonly artifact: UiArtifactKind;
  readonly fixture: UiArtifactFixture;
  readonly workspace: UiArtifactWorkspace;
  readonly viewport: UiViewport;
  readonly motion: MotionLevel;
  readonly model: UiMockModel;
  readonly environment: Readonly<Record<string, string>>;
  readonly clock: DeterministicClock;
}

export interface UiArtifactLauncher {
  readonly artifact: UiArtifactKind;
  launch(context: UiLaunchContext): Promise<UiArtifactSession>;
}

export interface UiHarnessOptions {
  readonly launchers: readonly UiArtifactLauncher[];
  createWorkspace(artifact: UiArtifactKind): Promise<UiArtifactWorkspace> | UiArtifactWorkspace;
  readonly mockModel: UiMockModel;
}

export interface UiEventTrace {
  readonly at: number;
  readonly event: string;
}

export interface UiArtifactProof {
  readonly fixture: UiFixtureId;
  readonly artifact: UiArtifactKind;
  readonly viewport: UiViewport;
  readonly motion: MotionLevel;
  readonly normalizedViewport: readonly string[];
  readonly normalizedWrites: string;
  readonly cursor: UiArtifactObservation["cursor"];
  readonly focus: string | undefined;
  readonly legend: readonly string[];
  readonly eventTrace: readonly UiEventTrace[];
}

interface ScheduledTask {
  readonly id: number;
  readonly at: number;
  readonly callback: () => void;
  cancelled: boolean;
}

export class DeterministicClock {
  private time = 0;
  private nextId = 1;
  private readonly tasks = new Map<number, ScheduledTask>();

  now(): number {
    return this.time;
  }

  schedule(delayMs: number, callback: () => void): () => void {
    const delay = Number.isFinite(delayMs) ? Math.max(0, Math.floor(delayMs)) : 0;
    const task: ScheduledTask = {
      id: this.nextId,
      at: this.time + delay,
      callback,
      cancelled: false,
    };
    this.nextId += 1;
    this.tasks.set(task.id, task);
    return (): void => {
      task.cancelled = true;
      this.tasks.delete(task.id);
    };
  }

  advance(milliseconds: number): void {
    const delta = Number.isFinite(milliseconds) ? Math.max(0, Math.floor(milliseconds)) : 0;
    const target = this.time + delta;
    for (;;) {
      const next = this.nextTask(target);
      if (next === undefined) break;
      this.tasks.delete(next.id);
      this.time = next.at;
      if (!next.cancelled) next.callback();
    }
    this.time = target;
  }

  pending(): number {
    return this.tasks.size;
  }

  private nextTask(target: number): ScheduledTask | undefined {
    let next: ScheduledTask | undefined;
    for (const task of this.tasks.values()) {
      if (task.cancelled || task.at > target) continue;
      if (next === undefined || task.at < next.at || (task.at === next.at && task.id < next.id)) {
        next = task;
      }
    }
    return next;
  }
}

export function normalizedUiText(text: string): string {
  return stripAnsi(text)
    .replace(/\r/g, "")
    .replace(/\/private\/var\/folders\/\S+/g, "<temp>")
    .replace(/\/var\/folders\/\S+/g, "<temp>")
    .replace(/\/tmp\/\S+/g, "<temp>")
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/g, "<time>")
    .split("\n")
    .map((line) => line.replace(/\s+$/u, ""))
    .join("\n");
}

export function createUiArtifactEnvironment(
  workspace: UiArtifactWorkspace,
  motion: MotionLevel,
  model: UiMockModel,
): Readonly<Record<string, string>> {
  return {
    HOME: workspace.home,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    NO_COLOR: "1",
    SYPI_CODING_AGENT_DIR: workspace.agentDir,
    SYPI_MOTION: motion,
    SYPI_OFFLINE: "1",
    SYPI_UI_MOCK_MODEL: model.baseUrl,
    TERM: "xterm-256color",
  };
}

export class UiArtifactHarness {
  private readonly options: UiHarnessOptions;
  private readonly launchers: ReadonlyMap<UiArtifactKind, UiArtifactLauncher>;

  constructor(options: UiHarnessOptions) {
    this.options = options;
    const launchers = new Map<UiArtifactKind, UiArtifactLauncher>();
    for (const launcher of options.launchers) {
      if (launchers.has(launcher.artifact)) {
        throw new Error(`duplicate ui artifact launcher: ${launcher.artifact}`);
      }
      launchers.set(launcher.artifact, launcher);
    }
    this.launchers = launchers;
  }

  async run(
    artifact: UiArtifactKind,
    fixture: UiArtifactFixture,
    viewport: UiViewport,
    motion: MotionLevel,
  ): Promise<UiArtifactProof> {
    const launcher = this.launchers.get(artifact);
    if (launcher === undefined) throw new Error(`missing ui artifact launcher: ${artifact}`);
    assertViewport(viewport);
    const workspace = await this.options.createWorkspace(artifact);
    const clock = new DeterministicClock();
    const trace: UiEventTrace[] = [];
    let session: UiArtifactSession | undefined;
    try {
      const context: UiLaunchContext = {
        artifact,
        fixture,
        workspace,
        viewport,
        motion,
        model: this.options.mockModel,
        environment: createUiArtifactEnvironment(workspace, motion, this.options.mockModel),
        clock,
      };
      trace.push({ at: clock.now(), event: "launch" });
      session = await launcher.launch(context);
      for (const action of fixture.actions ?? []) {
        await this.applyAction(session, action, clock, trace);
      }
      await session.quiesce();
      if (fixture.requiresTeardown === true) await this.assertTeardown(session, clock, trace);
      const observation = session.observe();
      const proof = this.proof(artifact, fixture, viewport, motion, observation, trace);
      this.assertFixture(proof, fixture, observation);
      return proof;
    } catch (error: unknown) {
      throw new Error(this.failure(artifact, fixture, viewport, motion, session, trace, error), {
        cause: error,
      });
    } finally {
      if (session !== undefined && fixture.requiresTeardown !== true) await session.dispose();
      await workspace.cleanup();
    }
  }

  private async applyAction(
    session: UiArtifactSession,
    action: UiFixtureAction,
    clock: DeterministicClock,
    trace: UiEventTrace[],
  ): Promise<void> {
    switch (action.type) {
      case "key":
        await session.key(action.key);
        trace.push({ at: clock.now(), event: `key:${action.key}` });
        return;
      case "text":
        await session.text(action.text);
        trace.push({ at: clock.now(), event: `text:${action.text}` });
        return;
      case "pointer":
        await session.pointer(action);
        trace.push({ at: clock.now(), event: `pointer:${action.column},${action.row}` });
        return;
      case "resize":
        assertViewport(action.viewport);
        await session.resize(action.viewport);
        trace.push({
          at: clock.now(),
          event: `resize:${action.viewport.columns}x${action.viewport.rows}`,
        });
        return;
      case "advance":
        clock.advance(action.milliseconds);
        trace.push({ at: clock.now(), event: `advance:${action.milliseconds}` });
        return;
    }
  }

  private proof(
    artifact: UiArtifactKind,
    fixture: UiArtifactFixture,
    viewport: UiViewport,
    motion: MotionLevel,
    observation: UiArtifactObservation,
    trace: readonly UiEventTrace[],
  ): UiArtifactProof {
    for (const line of observation.viewport) {
      if (visibleWidth(line) > viewport.columns) {
        throw new Error(`viewport overflow: ${visibleWidth(line)} > ${viewport.columns}`);
      }
    }
    return {
      fixture: fixture.id,
      artifact,
      viewport,
      motion,
      normalizedViewport: observation.viewport.map(normalizedUiText),
      normalizedWrites: normalizedUiText(observation.terminalWrites),
      cursor: observation.cursor,
      focus: observation.focus,
      legend: observation.legend.map(normalizedUiText),
      eventTrace: [...trace],
    };
  }

  private assertFixture(
    proof: UiArtifactProof,
    fixture: UiArtifactFixture,
    observation: UiArtifactObservation,
  ): void {
    if (fixture.requiresCancel === true && observation.cancelled !== true) {
      throw new Error("fixture did not reach a safe cancel state");
    }
    for (const legend of fixture.legend) {
      if (!proof.legend.includes(legend)) throw new Error(`missing active legend: ${legend}`);
    }
  }

  private async assertTeardown(
    session: UiArtifactSession,
    clock: DeterministicClock,
    trace: UiEventTrace[],
  ): Promise<void> {
    await session.dispose();
    trace.push({ at: clock.now(), event: "teardown" });
    const before = session.observe().terminalWrites;
    await session.quiesce();
    const after = session.observe().terminalWrites;
    if (after !== before) {
      throw new Error(`post-teardown terminal write: ${normalizedUiText(after)}`);
    }
  }

  private failure(
    artifact: UiArtifactKind,
    fixture: UiArtifactFixture,
    viewport: UiViewport,
    motion: MotionLevel,
    session: UiArtifactSession | undefined,
    trace: readonly UiEventTrace[],
    error: unknown,
  ): string {
    const detail = error instanceof Error ? error.message : String(error);
    const observation = session?.observe();
    return [
      `ui artifact fixture failed: ${fixture.id}`,
      `artifact: ${artifact}`,
      `viewport: ${viewport.columns}x${viewport.rows}`,
      `motion: ${motion}`,
      `error: ${detail}`,
      `normalized bytes: ${normalizedUiText(observation?.terminalWrites ?? "")}`,
      `event trace: ${trace.map((entry) => `${entry.at}:${entry.event}`).join(", ")}`,
    ].join("\n");
  }
}

function assertViewport(viewport: UiViewport): void {
  if (!Number.isInteger(viewport.columns) || viewport.columns < 1) {
    throw new Error(`invalid viewport columns: ${viewport.columns}`);
  }
  if (!Number.isInteger(viewport.rows) || viewport.rows < 1) {
    throw new Error(`invalid viewport rows: ${viewport.rows}`);
  }
}
