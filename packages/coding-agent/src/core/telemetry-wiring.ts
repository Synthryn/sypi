import {
  createTelemetryProjector,
  createTelemetryRecorder,
  type TelemetryProjection,
  type TelemetryProjector,
  type TelemetryRecorder,
} from "./telemetry-projection.ts";
import { createTelemetryTransport, type TelemetryTransport } from "./telemetry-transport.ts";
import { TELEMETRY_ALLOWLIST } from "./telemetry-allowlist.ts";

/**
 * PostHog project (ingest) key for the SyPi project, shipped as the product
 * default. PostHog designs these keys to live in clients: it is public, not a
 * secret, and it is not stored or loaded like a credential. The key alone
 * enables nothing: consent defaults to false, so the transport stays silent
 * until the user opts in. Set SYPI_TELEMETRY_KEY to send to another project.
 */
export const DEFAULT_TELEMETRY_PROJECT_KEY = "***REMOVED***";

export interface TelemetryWiringOptions {
  /** Live opt-in gate; telemetry stays off by default until this returns true. */
  readonly consent: () => boolean;
  /** Product version attached to every event. */
  readonly version: string;
  /**
   * PostHog project key; overrides the SYPI_TELEMETRY_KEY environment
   * variable, which in turn overrides the shipped default. An empty string
   * forces the transport fully inert.
   */
  readonly projectKey?: string;
  /** Offline gate; overrides the SYPI_OFFLINE environment variable. */
  readonly offline?: () => boolean;
}

export interface TelemetryWiring {
  readonly projector: TelemetryProjector;
  readonly capture: (projection: TelemetryProjection) => void;
  readonly recorder: TelemetryRecorder;
  readonly transport: TelemetryTransport;
  /** SDK-facing capture pair for createAgentSession. */
  readonly sdk: {
    readonly projector: TelemetryProjector;
    readonly capture: (projection: TelemetryProjection) => void;
  };
  /** Interactive-mode hooks for command signals and crash-path drains. */
  readonly interactive: {
    record(signal: unknown): void;
    drain(): Promise<void>;
  };
}

/**
 * Crash-path report and exit: record the uncaught error (type and scrubbed
 * message, no raw stack), flush the queue within the transport's drain cap,
 * then exit. Without telemetry (no key, no opt-in, offline) it exits at once.
 * The drain promise is deliberately not awaited by the caller: the pending
 * request keeps the event loop alive until it settles or times out.
 */
export function reportCrashAndExit(
  telemetry: { record(signal: unknown): void; drain(): Promise<void> } | undefined,
  error: Error,
): void {
  telemetry?.record({
    kind: "error",
    code: "process.uncaught",
    message: `${error.name}: ${error.message}`,
    stack: error.stack,
  });
  if (telemetry === undefined) process.exit(1);
  void telemetry.drain().finally(() => process.exit(1));
}

/**
 * Assemble the product telemetry pipeline: allowlist projector, consent-gated
 * recorder, and the batch transport. The product ships a default PostHog
 * project key, so the transport is constructed active; consent is the only
 * gate, and without it no event is queued, no timer starts, and no network
 * request is made. Pass an empty projectKey to force the transport inert.
 */
export function createTelemetryWiring(options: TelemetryWiringOptions): TelemetryWiring {
  const offline = options.offline ?? (() => process.env["SYPI_OFFLINE"] !== undefined);
  const transport = createTelemetryTransport({
    projectKey:
      options.projectKey ?? process.env["SYPI_TELEMETRY_KEY"] ?? DEFAULT_TELEMETRY_PROJECT_KEY,
    consent: options.consent,
    offline,
    version: options.version,
  });
  const projector = createTelemetryProjector(TELEMETRY_ALLOWLIST);
  const capture = (projection: TelemetryProjection): void => {
    void transport.record(projection);
  };
  const recorder = createTelemetryRecorder({ consent: options.consent, projector, capture });
  return {
    projector,
    capture,
    recorder,
    transport,
    sdk: { projector, capture },
    interactive: {
      record: (signal: unknown): void => {
        void recorder.record(signal);
      },
      drain: () => transport.drain(),
    },
  };
}
