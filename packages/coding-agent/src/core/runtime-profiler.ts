import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import type { Profiler, Session as InspectorSession } from "node:inspector";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { join } from "node:path";
import { stateDir } from "./paths.ts";

const PROFILE_DOMAIN = "performance";
const EVENT_LOOP_RESOLUTION_MS = 10;
const CPU_SAMPLING_INTERVAL_US = 1_000;
const TOP_CPU_FUNCTIONS = 10;
const RUNTIME_PROFILE_ENV = "SYPI_PROFILE";

export interface ProfileMetricsSource {
  setPerformanceMetricsEnabled(enabled: boolean): void;
  getPerformanceMetrics(): TuiPerformanceSnapshot;
}

export interface TuiPerformanceSnapshot {
  readonly renderCount: number;
  readonly totalRenderMs: number;
  readonly maxRenderMs: number;
  readonly slowRenderCount: number;
  readonly fullRedraws: number;
}

export interface CpuHotspot {
  readonly functionName: string;
  readonly location: string;
  readonly selfMs: number;
  readonly share: number;
}

export interface RuntimeProfileReport {
  readonly version: 1;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly durationMs: number;
  readonly cpuSamples: number;
  readonly topCpuFunctions: readonly CpuHotspot[];
  readonly eventLoop: {
    readonly samples: number;
    readonly meanMs: number;
    readonly p95Ms: number;
    readonly p99Ms: number;
    readonly maxMs: number;
  };
  readonly tui: TuiPerformanceSnapshot;
  readonly cpuProfilePath: string;
  readonly reportPath: string;
}

export interface RuntimeProfileResult {
  readonly report: RuntimeProfileReport;
  readonly reportText: string;
}

export interface RuntimeProfilerOptions {
  readonly outputDirectory?: string;
  readonly now?: () => number;
  readonly processId?: number;
}

export function isRuntimeProfileEnabled(
  value: string | undefined = process.env[RUNTIME_PROFILE_ENV],
): boolean {
  if (value === undefined) return false;
  const normalized = value.toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

type EventLoopMetrics = RuntimeProfileReport["eventLoop"];
type EventLoopHistogram = ReturnType<typeof monitorEventLoopDelay>;

let profileSequence = 0;

function asError(error: unknown, prefix: string): Error {
  if (error instanceof Error) return new Error(`${prefix}: ${error.message}`, { cause: error });
  return new Error(`${prefix}: ${String(error)}`, { cause: error });
}

function postProfilerEnable(session: InspectorSession): Promise<void> {
  return new Promise((resolve, reject) => {
    session.post("Profiler.enable", (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function postSamplingInterval(session: InspectorSession): Promise<void> {
  return new Promise((resolve, reject) => {
    session.post(
      "Profiler.setSamplingInterval",
      { interval: CPU_SAMPLING_INTERVAL_US },
      (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      },
    );
  });
}

function postProfilerStart(session: InspectorSession): Promise<void> {
  return new Promise((resolve, reject) => {
    session.post("Profiler.start", (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function postProfilerStop(session: InspectorSession): Promise<Profiler.Profile> {
  return new Promise((resolve, reject) => {
    session.post("Profiler.stop", (error, params) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(params.profile);
    });
  });
}

function postProfilerDisable(session: InspectorSession): Promise<void> {
  return new Promise((resolve, reject) => {
    session.post("Profiler.disable", (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function millisecondsFromNanoseconds(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value / 1_000_000 : 0;
}

function readEventLoopMetrics(histogram: EventLoopHistogram): EventLoopMetrics {
  return {
    samples: histogram.count,
    meanMs: millisecondsFromNanoseconds(histogram.mean),
    p95Ms: millisecondsFromNanoseconds(histogram.percentile(95)),
    p99Ms: millisecondsFromNanoseconds(histogram.percentile(99)),
    maxMs: millisecondsFromNanoseconds(histogram.max),
  };
}

function cpuFunctionLocation(node: Profiler.ProfileNode): string {
  const { url, lineNumber, columnNumber } = node.callFrame;
  const source = url.trim() || "<native>";
  const line = lineNumber === undefined ? "" : `:${lineNumber + 1}`;
  const column = columnNumber === undefined ? "" : `:${columnNumber + 1}`;
  return `${source}${line}${column}`;
}

function summarizeCpuProfile(profile: Profiler.Profile): {
  samples: number;
  hotspots: CpuHotspot[];
} {
  const samples = profile.samples ?? [];
  const fallbackWeight =
    samples.length > 0 ? Math.max(1, profile.endTime - profile.startTime) / samples.length : 1;
  const nodeById = new Map(profile.nodes.map((node) => [node.id, node]));
  const weightsByFunction = new Map<
    string,
    { functionName: string; location: string; weight: number }
  >();
  let totalWeight = 0;

  for (const [index, nodeId] of samples.entries()) {
    const node = nodeById.get(nodeId);
    if (node === undefined) continue;
    const weight = profile.timeDeltas?.[index] ?? fallbackWeight;
    if (!Number.isFinite(weight) || weight <= 0) continue;
    const functionName = node.callFrame.functionName.trim() || "(anonymous)";
    const location = cpuFunctionLocation(node);
    const key = `${functionName}\u0000${location}`;
    const previous = weightsByFunction.get(key);
    if (previous === undefined) {
      weightsByFunction.set(key, { functionName, location, weight });
    } else {
      previous.weight += weight;
    }
    totalWeight += weight;
  }

  const hotspots = [...weightsByFunction.values()]
    .toSorted((left, right) => right.weight - left.weight)
    .slice(0, TOP_CPU_FUNCTIONS)
    .map(({ functionName, location, weight }) => ({
      functionName,
      location,
      selfMs: weight / 1_000,
      share: totalWeight > 0 ? (weight / totalWeight) * 100 : 0,
    }));

  return { samples: samples.length, hotspots };
}

function formatMilliseconds(value: number): string {
  return `${value.toFixed(1)}ms`;
}

export function formatRuntimeProfileReport(report: RuntimeProfileReport): string {
  const topCpu =
    report.topCpuFunctions.length === 0
      ? ["  no cpu samples"]
      : report.topCpuFunctions.map(
          (hotspot) =>
            `  ${hotspot.share.toFixed(1).padStart(5)}% ${formatMilliseconds(hotspot.selfMs).padStart(10)} ${hotspot.functionName} (${hotspot.location})`,
        );
  return [
    "sypi performance profile",
    "",
    `started: ${report.startedAt}`,
    `ended: ${report.endedAt}`,
    `duration: ${formatMilliseconds(report.durationMs)}`,
    `cpu samples: ${report.cpuSamples}`,
    "",
    "event loop",
    `  samples: ${report.eventLoop.samples}`,
    `  mean: ${formatMilliseconds(report.eventLoop.meanMs)}`,
    `  p95: ${formatMilliseconds(report.eventLoop.p95Ms)}`,
    `  p99: ${formatMilliseconds(report.eventLoop.p99Ms)}`,
    `  max: ${formatMilliseconds(report.eventLoop.maxMs)}`,
    "",
    "tui renders",
    `  count: ${report.tui.renderCount}`,
    `  average: ${formatMilliseconds(
      report.tui.renderCount > 0 ? report.tui.totalRenderMs / report.tui.renderCount : 0,
    )}`,
    `  max: ${formatMilliseconds(report.tui.maxRenderMs)}`,
    `  over frame budget: ${report.tui.slowRenderCount}`,
    `  full redraws: ${report.tui.fullRedraws}`,
    "",
    "top cpu functions",
    ...topCpu,
    "",
    `cpu profile: ${report.cpuProfilePath}`,
    `report: ${report.reportPath}`,
    "",
    "open the .cpuprofile file in Chrome DevTools or a compatible profiler viewer",
  ].join("\n");
}

export class RuntimeProfiler {
  private readonly source: ProfileMetricsSource;
  private readonly outputDirectory: string | undefined;
  private readonly now: () => number;
  private readonly processId: number;
  private state: "idle" | "running" | "stopping" = "idle";
  private session: InspectorSession | undefined;
  private eventLoop: EventLoopHistogram | undefined;
  private startedAt = 0;
  private stopPromise: Promise<RuntimeProfileResult> | undefined;

  constructor(source: ProfileMetricsSource, options: RuntimeProfilerOptions = {}) {
    this.source = source;
    this.outputDirectory = options.outputDirectory;
    this.now = options.now ?? Date.now;
    this.processId = options.processId ?? process.pid;
  }

  get active(): boolean {
    return this.state !== "idle";
  }

  async start(): Promise<void> {
    if (this.state !== "idle") {
      throw new Error("a performance profile is already running");
    }

    let inspectorModule: { Session: new () => InspectorSession };
    try {
      inspectorModule = await import("node:inspector");
    } catch (error: unknown) {
      throw asError(error, `${PROFILE_DOMAIN}: cpu profiling is unavailable in this runtime`);
    }

    const session = new inspectorModule.Session();
    const eventLoop = monitorEventLoopDelay({ resolution: EVENT_LOOP_RESOLUTION_MS });
    try {
      session.connect();
      await postProfilerEnable(session);
      await postSamplingInterval(session);
      await postProfilerStart(session);
      eventLoop.enable();
      this.source.setPerformanceMetricsEnabled(true);
      this.session = session;
      this.eventLoop = eventLoop;
      this.startedAt = this.now();
      this.state = "running";
    } catch (error: unknown) {
      eventLoop.disable();
      try {
        session.disconnect();
      } catch (disconnectError: unknown) {
        throw asError(disconnectError, `${PROFILE_DOMAIN}: failed to close cpu profiler`);
      }
      throw asError(error, `${PROFILE_DOMAIN}: failed to start cpu profiler`);
    }
  }

  async stop(): Promise<RuntimeProfileResult> {
    if (this.state === "stopping" && this.stopPromise !== undefined) {
      return this.stopPromise;
    }
    if (this.state !== "running" || this.session === undefined || this.eventLoop === undefined) {
      throw new Error("a performance profile is not running");
    }

    this.state = "stopping";
    const session = this.session;
    const eventLoop = this.eventLoop;
    this.stopPromise = this.finish(session, eventLoop);
    return this.stopPromise;
  }

  private async finish(
    session: InspectorSession,
    eventLoop: EventLoopHistogram,
  ): Promise<RuntimeProfileResult> {
    let profile: Profiler.Profile | undefined;
    let failed = false;
    let failure: unknown;

    try {
      profile = await postProfilerStop(session);
    } catch (error: unknown) {
      failed = true;
      failure = error;
    }

    const tui = this.source.getPerformanceMetrics();
    this.source.setPerformanceMetricsEnabled(false);
    const eventLoopMetrics = readEventLoopMetrics(eventLoop);
    eventLoop.disable();

    try {
      await postProfilerDisable(session);
    } catch (error: unknown) {
      if (!failed) {
        failed = true;
        failure = error;
      }
    }
    try {
      session.disconnect();
    } catch (error: unknown) {
      if (!failed) {
        failed = true;
        failure = error;
      }
    }

    this.session = undefined;
    this.eventLoop = undefined;
    this.state = "idle";
    this.stopPromise = undefined;

    if (failed) throw asError(failure, `${PROFILE_DOMAIN}: failed to stop cpu profiler`);
    if (profile === undefined) {
      throw new Error(`${PROFILE_DOMAIN}: cpu profiler returned no profile`);
    }

    const endedAt = this.now();
    const { samples, hotspots } = summarizeCpuProfile(profile);
    const reportBaseName = `sypi-profile-${this.startedAt}-${this.processId}-${++profileSequence}`;
    const outputDirectory = this.outputDirectory ?? stateDir("profiles");
    const cpuProfilePath = join(outputDirectory, `${reportBaseName}.cpuprofile`);
    const reportPath = join(outputDirectory, `${reportBaseName}.txt`);
    const report: RuntimeProfileReport = {
      version: 1,
      startedAt: new Date(this.startedAt).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      durationMs: Math.max(0, endedAt - this.startedAt),
      cpuSamples: samples,
      topCpuFunctions: hotspots,
      eventLoop: eventLoopMetrics,
      tui,
      cpuProfilePath,
      reportPath,
    };
    const reportText = formatRuntimeProfileReport(report);

    mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
    chmodSync(outputDirectory, 0o700);
    writeFileSync(cpuProfilePath, `${JSON.stringify(profile)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    writeFileSync(reportPath, `${reportText}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });

    return { report, reportText };
  }
}
