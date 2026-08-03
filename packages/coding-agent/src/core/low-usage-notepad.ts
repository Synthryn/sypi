import { join } from "node:path";
import type { ContextAppendCandidate } from "./context-append.ts";
import { readAtomicStateObject, updateAtomicStateObject } from "./atomic-state.ts";
import { readProfileBlock, type EffectiveProfileOptions } from "./profile.ts";

const NOTEPAD_FILE_SUFFIX = ".notepad.json";
const DEFAULT_THRESHOLD = 0.1;
const MAX_ITEM_CHARS = 240;
const MAX_ITEMS = 12;
const SESSION_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

export interface LowUsageNotepadSettings {
  readonly enabled: boolean;
  readonly threshold: number;
}

export interface LowUsageNotepad {
  readonly currentGoal: string;
  readonly openItems: readonly string[];
  readonly keyPaths: readonly string[];
}

export interface LowUsageNotepadRecallOptions {
  readonly sessionId: string;
  readonly appendBudgetTokens: number;
  readonly timestamp: number;
}

function bounded(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

function items(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
    .slice(0, MAX_ITEMS)
    .map((value) => bounded(value, MAX_ITEM_CHARS));
}

function isNotepad(value: unknown): value is LowUsageNotepad {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const note = value as Record<string, unknown>;
  return (
    typeof note["currentGoal"] === "string" &&
    Array.isArray(note["openItems"]) &&
    note["openItems"].every((item) => typeof item === "string") &&
    Array.isArray(note["keyPaths"]) &&
    note["keyPaths"].every((item) => typeof item === "string")
  );
}

export function readLowUsageNotepadSettings(
  options: EffectiveProfileOptions,
): LowUsageNotepadSettings {
  const block = readProfileBlock(options, "notepad");
  const threshold = block?.["threshold"];
  const configuredThreshold =
    typeof threshold === "number" && Number.isFinite(threshold) && threshold > 0 && threshold <= 1
      ? threshold
      : DEFAULT_THRESHOLD;
  return { enabled: block?.["enabled"] !== false, threshold: configuredThreshold };
}

export function shouldWriteLowUsageNotepad(
  remainingTokens: number,
  contextWindow: number,
  settings: LowUsageNotepadSettings,
): boolean {
  if (!settings.enabled || remainingTokens < 0 || contextWindow <= 0) return false;
  return remainingTokens / contextWindow <= settings.threshold;
}

export function lowUsageNotepadPath(sessionDir: string, sessionId: string): string {
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error("invalid session id for low-usage notepad");
  }
  return join(sessionDir, `${sessionId}${NOTEPAD_FILE_SUFFIX}`);
}

export function writeLowUsageNotepad(path: string, note: LowUsageNotepad): void {
  const boundedNote: LowUsageNotepad = {
    currentGoal: bounded(note.currentGoal.trim(), MAX_ITEM_CHARS),
    openItems: items(note.openItems),
    keyPaths: items(note.keyPaths),
  };
  updateAtomicStateObject(path, () => ({ version: 1, ...boundedNote }));
}

export function readLowUsageNotepad(path: string): LowUsageNotepad | undefined {
  const value = readAtomicStateObject(path);
  return value !== undefined && isNotepad(value)
    ? {
        currentGoal: bounded(value.currentGoal.trim(), MAX_ITEM_CHARS),
        openItems: items(value.openItems),
        keyPaths: items(value.keyPaths),
      }
    : undefined;
}

export function formatLowUsageNotepad(note: LowUsageNotepad, maxChars = 1_200): string {
  const lines = [
    "[sypi notepad]",
    `goal: ${note.currentGoal}`,
    ...(note.openItems.length > 0 ? ["open:", ...note.openItems.map((item) => `- ${item}`)] : []),
    ...(note.keyPaths.length > 0 ? ["paths:", ...note.keyPaths.map((path) => `- ${path}`)] : []),
  ];
  return bounded(lines.join("\n"), Math.max(1, maxChars));
}

/** Read a persisted note as an optional, admission-controlled memory append. */
export function recallLowUsageNotepad(
  path: string,
  options: LowUsageNotepadRecallOptions,
): ContextAppendCandidate | undefined {
  if (!SESSION_ID_PATTERN.test(options.sessionId)) {
    throw new Error("invalid session id for low-usage notepad");
  }
  if (!Number.isSafeInteger(options.appendBudgetTokens) || options.appendBudgetTokens <= 0)
    return undefined;
  const note = readLowUsageNotepad(path);
  if (
    note === undefined ||
    (note.currentGoal === "" && note.openItems.length === 0 && note.keyPaths.length === 0)
  ) {
    return undefined;
  }
  const content = formatLowUsageNotepad(note, options.appendBudgetTokens);
  return {
    id: `notepad:${options.sessionId}`,
    source: "notepad",
    kind: "memory",
    content: { role: "user", content, timestamp: options.timestamp },
    required: false,
    value: 1,
    worstCaseTokens: content.length,
  };
}
