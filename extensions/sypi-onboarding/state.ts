/**
 * sypi-onboarding/state — the domain's own first-run marker, plus the
 * neighbour files a finished flow writes without importing their owners:
 * the diagnostics consent fields and the host's package install list.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Static, Type } from "typebox";
import { Check } from "typebox/value";
import { settingsPath, sypiHome } from "../../core/paths.ts";
import { readJsonState, updateJsonState } from "../../core/state.ts";
import { readProfile, setProfileField, writeProfile } from "../../core/profile.ts";

const STATE_VERSION = 1;

const ONBOARDING_SCHEMA = Type.Object({
  version: Type.Optional(Type.Integer({ minimum: 1 })),
  /** When the flow last finished or was skipped; presence gates the first-run ask. */
  completedAt: Type.Optional(Type.Integer({ minimum: 0 })),
});

export type OnboardingState = Static<typeof ONBOARDING_SCHEMA>;

export function onboardingStatePath(): string {
  return join(sypiHome(), "onboarding.json");
}

/** Whether the first-run flow already ran (finished or was skipped). */
export function onboardingCompleted(): boolean {
  return readJsonState(onboardingStatePath(), ONBOARDING_SCHEMA, {}).completedAt !== undefined;
}

export function markOnboarded(now: number): void {
  updateJsonState(onboardingStatePath(), ONBOARDING_SCHEMA, {}, (current) => ({
    ...current,
    completedAt: now,
    version: STATE_VERSION,
  }));
}

export type TelemetryAnswer = "granted" | "denied";

/**
 * The consent fields of the diagnostics domain's state file, mirrored here
 * because extensions never import each other (the seam sypi-profile also uses
 * for the roster paths). `askedAt` presence is what stops that domain asking
 * a second time, and `consentSource` must be the literal "prompt" or its
 * reader treats the file as unanswered.
 */
const CONSENT_SCHEMA = Type.Object({
  version: Type.Optional(Type.Integer({ minimum: 1 })),
  consent: Type.Optional(Type.Union([Type.Literal("granted"), Type.Literal("denied")])),
  askedAt: Type.Optional(Type.Integer({ minimum: 0 })),
  consentSource: Type.Optional(Type.Literal("prompt")),
});

export function diagnosticsStatePath(): string {
  return join(sypiHome(), "diagnostics.json");
}

/** Record the telemetry answer where the diagnostics domain reads it. */
export function recordTelemetryAnswer(consent: TelemetryAnswer, now: number): void {
  updateJsonState(
    diagnosticsStatePath(),
    CONSENT_SCHEMA,
    { version: STATE_VERSION },
    (current) => ({
      ...current,
      consent,
      consentSource: "prompt" as const,
      askedAt: current.askedAt ?? now,
      version: current.version ?? STATE_VERSION,
    }),
  );
}

/** Persist the freedom answer on the chosen profile; false when it cannot be read. */
export function recordPosture(profile: string, posture: string): boolean {
  const current = readProfile(profile);
  if (current === undefined) return false;
  writeProfile(setProfileField(current, "approval.posture", posture));
  return true;
}

export interface ShelfEntry {
  readonly name: string;
  readonly summary: string;
  /** The source string the host install list stores. */
  readonly source: string;
}

const INDEX_SCHEMA = Type.Object({
  version: Type.Literal(1),
  extensions: Type.Array(
    Type.Object({
      name: Type.String(),
      summary: Type.String(),
      source: Type.Union([
        Type.Object({ kind: Type.Literal("bundled"), path: Type.String() }),
        Type.Object({ kind: Type.Literal("remote"), spec: Type.String() }),
      ]),
    }),
  ),
});

/** This repository's root — the anchor a bundled index entry resolves against. */
const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The optional-extension shelf, read from the ext domain's seeded global
 * index (seeded at load, before any session starts). Absent or malformed
 * reads as an empty shelf rather than a failure.
 */
export function shelfEntries(): ShelfEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(sypiHome(), "ext", "index.json"), "utf8"));
  } catch {
    return [];
  }
  if (!Check(INDEX_SCHEMA, parsed)) return [];
  return parsed.extensions.map((entry) => ({
    name: entry.name,
    summary: entry.summary,
    source:
      entry.source.kind === "bundled" ? join(PACKAGE_ROOT, entry.source.path) : entry.source.spec,
  }));
}

export type InstallOutcome = "written" | "unchanged" | "unreadable";

/**
 * Append sources to the host's install list (`settings.json` `packages`),
 * leaving every other field untouched. Unreadable settings mean no write —
 * clobbering a user's settings to add extras is never the right trade.
 */
export function appendInstalls(sources: readonly string[]): InstallOutcome {
  const path = settingsPath();
  let settings: Record<string, unknown> = {};
  if (existsSync(path)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return "unreadable";
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "unreadable";
    settings = parsed as Record<string, unknown>;
  }
  const list = Array.isArray(settings["packages"]) ? [...(settings["packages"] as unknown[])] : [];
  const listed = new Set<string>();
  for (const item of list) {
    if (typeof item === "string") listed.add(item);
    else if (typeof item === "object" && item !== null) {
      const source = (item as { source?: unknown }).source;
      if (typeof source === "string") listed.add(source);
    }
  }
  const missing = sources.filter((source) => !listed.has(source));
  if (missing.length === 0) return "unchanged";
  list.push(...missing);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ ...settings, packages: list }, null, 2)}\n`);
  return "written";
}
