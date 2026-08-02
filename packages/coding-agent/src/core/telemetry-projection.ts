import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";

const MAX_NAME_CHARS = 64;
const MAX_STACK_CHARS = 16_384;
const MAX_ALLOWLIST_ENTRIES = 128;
const MAX_STACK_FRAMES = 8;
const MAX_STACK_SEGMENTS = 6;
const MAX_SOURCE_PATH_CHARS = 160;

const TelemetryProjectionAllowlistSchema = Type.Object(
  {
    errors: Type.Array(Type.String()),
    features: Type.Array(Type.String()),
    tools: Type.Array(Type.String()),
    commands: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);

const ErrorSignalSchema = Type.Object(
  {
    kind: Type.Literal("error"),
    code: Type.String({ minLength: 1, maxLength: MAX_NAME_CHARS }),
    stack: Type.Optional(Type.String({ maxLength: MAX_STACK_CHARS })),
  },
  { additionalProperties: false },
);

const UsageSignalSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("feature"), Type.Literal("tool"), Type.Literal("command")]),
    name: Type.String({ minLength: 1, maxLength: MAX_NAME_CHARS }),
    count: Type.Integer({ minimum: 1, maximum: 10_000 }),
  },
  { additionalProperties: false },
);

const TelemetrySignalSchema = Type.Union([ErrorSignalSchema, UsageSignalSchema]);

type TelemetrySignal = Static<typeof TelemetrySignalSchema>;

export interface TelemetryProjectionAllowlist {
  readonly errors: readonly string[];
  readonly features: readonly string[];
  readonly tools: readonly string[];
  readonly commands: readonly string[];
}

export type TelemetryProjection =
  | {
      readonly event: "sypi.error";
      readonly properties: {
        readonly code: string;
        readonly stack: readonly string[];
      };
    }
  | {
      readonly event: "sypi.feature" | "sypi.tool" | "sypi.command";
      readonly properties: {
        readonly name: string;
        readonly count: number;
      };
    };

export interface TelemetryProjector {
  project(signal: unknown): TelemetryProjection | undefined;
}

export type TelemetryRecordResult = "disabled" | "rejected" | "recorded" | "failed";

export interface TelemetryRecorder {
  record(signal: unknown): TelemetryRecordResult;
}

export interface TelemetryRecorderOptions {
  readonly consent: () => boolean;
  readonly projector: TelemetryProjector;
  readonly capture: (projection: TelemetryProjection) => void;
}

const APPROVED_NAME = /^[a-z][a-z0-9]*(?:[._:-][a-z0-9]+){0,5}$/u;
const SOURCE_SEGMENT = /^[A-Za-z0-9_.-]+$/u;
const SOURCE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FRAME_PAREN = /\(([^()]+):(\d+):(\d+)\)\s*$/u;
const FRAME_BARE = /\bat\s+([^\s()]+):(\d+):(\d+)\s*$/u;
const EXTERNAL_FRAME = "<external>";

function approvedSet(label: string, entries: readonly string[]): ReadonlySet<string> {
  if (entries.length > MAX_ALLOWLIST_ENTRIES) {
    throw new RangeError(`telemetry ${label} allowlist exceeds ${MAX_ALLOWLIST_ENTRIES} entries`);
  }
  const approved = new Set<string>();
  for (const entry of entries) {
    if (!APPROVED_NAME.test(entry)) {
      throw new TypeError(`telemetry ${label} allowlist contains an invalid name`);
    }
    approved.add(entry);
  }
  return approved;
}

function isTelemetryProjectionAllowlist(value: unknown): value is TelemetryProjectionAllowlist {
  return Check(TelemetryProjectionAllowlistSchema, value);
}

function sourcePath(raw: string): string | undefined {
  let file = raw;
  if (raw.startsWith("file://")) {
    try {
      file = fileURLToPath(raw);
    } catch {
      return undefined;
    }
  }
  if (!isAbsolute(file)) return undefined;

  const local = relative(SOURCE_ROOT, resolve(file));
  if (local === "" || local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) {
    return undefined;
  }
  const segments = local.split(sep);
  if (
    segments.length > MAX_STACK_SEGMENTS ||
    segments.some((segment) => !SOURCE_SEGMENT.test(segment))
  ) {
    return undefined;
  }
  const admitted = segments.join("/");
  return admitted.length <= MAX_SOURCE_PATH_CHARS ? admitted : undefined;
}

function projectFrame(line: string): string | undefined {
  if (!/^\s*at\s/u.test(line)) return undefined;
  const match = FRAME_PAREN.exec(line) ?? FRAME_BARE.exec(line);
  const rawFile = match?.[1];
  const rawLine = match?.[2];
  const rawColumn = match?.[3];
  if (rawFile === undefined || rawLine === undefined || rawColumn === undefined) {
    return EXTERNAL_FRAME;
  }
  if (rawLine.length > 8 || rawColumn.length > 8) return EXTERNAL_FRAME;
  const lineNumber = Number(rawLine);
  const columnNumber = Number(rawColumn);
  if (lineNumber < 1 || columnNumber < 1) return EXTERNAL_FRAME;
  const file = sourcePath(rawFile);
  if (file === undefined) return EXTERNAL_FRAME;
  return `${file}:${lineNumber}:${columnNumber}`;
}

export function projectTelemetryStack(stack: string | undefined): readonly string[] {
  if (stack === undefined || stack.length > MAX_STACK_CHARS) return Object.freeze([]);
  const frames: string[] = [];
  for (const line of stack.split("\n")) {
    const frame = projectFrame(line);
    if (frame === undefined) continue;
    frames.push(frame);
    if (frames.length === MAX_STACK_FRAMES) break;
  }
  return Object.freeze(frames);
}

function frozenProjection(projection: TelemetryProjection): TelemetryProjection {
  Object.freeze(projection.properties);
  return Object.freeze(projection);
}

export function createTelemetryProjector(
  allowlist: unknown,
): TelemetryProjector {
  if (!isTelemetryProjectionAllowlist(allowlist)) {
    throw new TypeError("telemetry projection configuration is invalid");
  }
  const approved = {
    error: approvedSet("error", allowlist.errors),
    feature: approvedSet("feature", allowlist.features),
    tool: approvedSet("tool", allowlist.tools),
    command: approvedSet("command", allowlist.commands),
  } as const;

  return Object.freeze({
    project(signal: unknown): TelemetryProjection | undefined {
      if (!Check(TelemetrySignalSchema, signal)) return undefined;
      const value: TelemetrySignal = signal;
      if (value.kind === "error") {
        if (!approved.error.has(value.code)) return undefined;
        return frozenProjection({
          event: "sypi.error",
          properties: {
            code: value.code,
            stack: projectTelemetryStack(value.stack),
          },
        });
      }
      if (!approved[value.kind].has(value.name)) return undefined;
      return frozenProjection({
        event: `sypi.${value.kind}`,
        properties: { name: value.name, count: value.count },
      });
    },
  });
}

export function createTelemetryRecorder(options: TelemetryRecorderOptions): TelemetryRecorder {
  return Object.freeze({
    record(signal: unknown): TelemetryRecordResult {
      let consent = false;
      try {
        consent = options.consent();
      } catch {
        return "disabled";
      }
      if (!consent) return "disabled";
      const projection = options.projector.project(signal);
      if (projection === undefined) return "rejected";
      try {
        options.capture(projection);
        return "recorded";
      } catch {
        return "failed";
      }
    },
  });
}
