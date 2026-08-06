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
const MAX_MESSAGE_CHARS = 512;

const ERROR_TYPE_NAME = /^[A-Z][A-Za-z0-9_$]{0,63}$/u;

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
    type: Type.Optional(Type.String({ maxLength: 64 })),
    message: Type.Optional(Type.String({ maxLength: MAX_MESSAGE_CHARS })),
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
        readonly type?: string;
        readonly message?: string;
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

// Error messages are the one free-text field telemetry may carry. Everything
// that could name a user file, machine, or credential is removed before the
// projection is admitted: absolute and URL paths, bare file-like tokens,
// common credential shapes, secret-keyed assignments, and environment-style
// NAME=value pairs. Pattern matching is a net, not proof: a value that reads
// like none of these still passes, and anything left over is capped at
// MAX_MESSAGE_CHARS.
const MESSAGE_PATH_TOKEN = /(?:file:\/\/|[A-Za-z]:[\\/]|\/|~\/)[^\s"'<>`]+/gu;
const MESSAGE_URL_TOKEN = /\bhttps?:\/\/[^\s"'<>`]+/gu;
const MESSAGE_FILE_TOKEN =
  /\b[\w./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|markdown|py|rb|go|rs|c|h|cpp|sh|bash|yml|yaml|toml|ini|sql|db|log|txt|env|pem|key|p12|pem)\b/giu;
const MESSAGE_CREDENTIAL_TOKENS: readonly RegExp[] = [
  /sk-(?:live|test)-[A-Za-z0-9-]{12,}/gu,
  /sk_live_[A-Za-z0-9]{16,}|pk_live_[A-Za-z0-9]{16,}/gu,
  /AKIA[0-9A-Z]{16}/gu,
  /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/gu,
  /AIza[0-9A-Za-z_-]{30,}/gu,
  /xox[baprs]-[A-Za-z0-9-]{10,}/gu,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu,
  /\b(?:api[_-]?key|apikey|token|secret|password|passwd|auth|credential)s?\s*[:=]\s*[^\s,;]+/giu,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/giu,
  /\b[A-Z][A-Z0-9_]{2,}=[^\s,;]+/gu,
];

export function sanitizeTelemetryMessage(raw: string): string {
  let value = raw;
  for (const token of [MESSAGE_PATH_TOKEN, MESSAGE_URL_TOKEN, MESSAGE_FILE_TOKEN]) {
    value = value.replace(token, " ");
  }
  for (const token of MESSAGE_CREDENTIAL_TOKENS) {
    value = value.replace(token, " ");
  }
  value = value
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return value.slice(0, MAX_MESSAGE_CHARS);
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

export function createTelemetryProjector(allowlist: unknown): TelemetryProjector {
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
        // A non-identifier error type (extension code can throw arbitrary
        // objects) is dropped rather than rejected, so an odd name never
        // costs the crash event itself.
        const type =
          value.type !== undefined && ERROR_TYPE_NAME.test(value.type) ? value.type : undefined;
        let message: string | undefined;
        if (value.message !== undefined) {
          message = sanitizeTelemetryMessage(value.message);
          // A message that is nothing but paths or credentials is rejected
          // outright rather than sent emptied, so hostile values stay out.
          if (message === "") return undefined;
        }
        return frozenProjection({
          event: "sypi.error",
          properties: {
            code: value.code,
            ...(type === undefined ? {} : { type }),
            ...(message === undefined ? {} : { message }),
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
