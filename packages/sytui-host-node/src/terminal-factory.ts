import { validateContractValue, type ResourceProfile } from "@sytui/spec";

import {
  createTerminalApp as createCoreTerminalApp,
  runTerminalApp as runCoreTerminalApp,
  TerminalAppError,
  type TerminalApp,
  type TerminalAppOptions,
  type TerminalAppRunReceipt,
} from "./app.ts";
import {
  createApp,
  runApp,
  type TerminalAppFacade,
  type TerminalAppFacadeOptions,
} from "./facade.ts";
import { InputInteractionHost } from "./interaction-host.ts";
import { NodeTerminalHost } from "./host-node.ts";
import type { EncoderProfile } from "./encoder.ts";
import { TerminalSession } from "./session.ts";

/**
 * The public app factory keeps the host lifecycle explicit while making the
 * source/facade path the familiar application entry point. The session is
 * injected as a lifecycle witness: callers must construct the host with the
 * same new session and must not reuse either object after opening it.
 */
export interface TerminalAppFactoryOptions<State, Root> extends TerminalAppFacadeOptions<
  State,
  Root
> {
  readonly session: TerminalSession;
}

/**
 * Create a source-backed terminal app. Low-level TerminalApp options remain
 * accepted for compatibility; new application code should provide `source`,
 * `renderRoot`, and the explicit session witness.
 */
export function createTerminalApp<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): TerminalAppFacade<State, Root>;
export function createTerminalApp(options: TerminalAppOptions): TerminalApp;
export function createTerminalApp(
  options: TerminalAppOptions | TerminalAppFactoryOptions<unknown, unknown>,
): TerminalApp | TerminalAppFacade<unknown, unknown> {
  if (isFacadeOptions(options)) {
    return createApp(validateFactoryOptions(options));
  }
  return createCoreTerminalApp(options);
}

/** Run a source-backed terminal app to its bounded terminal receipt. */
export function runTerminalApp<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): Promise<TerminalAppRunReceipt>;
export function runTerminalApp(options: TerminalAppOptions): Promise<TerminalAppRunReceipt>;
export function runTerminalApp(
  options: TerminalAppOptions | TerminalAppFactoryOptions<unknown, unknown>,
): Promise<TerminalAppRunReceipt> {
  if (isFacadeOptions(options)) {
    return runApp(validateFactoryOptions(options));
  }
  return runCoreTerminalApp(options);
}

function validateFactoryOptions<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): TerminalAppFactoryOptions<State, Root> {
  if (!(options.host instanceof NodeTerminalHost)) {
    throw factoryError("an injected NodeTerminalHost", "a different host value");
  }
  if (!(options.interaction instanceof InputInteractionHost)) {
    throw factoryError("an injected InputInteractionHost", "a different interaction value");
  }
  if (!(options.session instanceof TerminalSession)) {
    throw factoryError("an injected TerminalSession", "a different session value");
  }
  const hostSnapshot = options.host.snapshot;
  const sessionSnapshot = options.session.snapshot;
  if (hostSnapshot.state !== "new") {
    throw factoryError("a new terminal host", hostSnapshot.state);
  }
  if (sessionSnapshot.state !== "new") {
    throw factoryError("a new terminal session", sessionSnapshot.state);
  }
  if (
    hostSnapshot.session.surfaceId !== sessionSnapshot.surfaceId ||
    hostSnapshot.session.surfaceKind !== sessionSnapshot.surfaceKind ||
    hostSnapshot.session.routeGeneration !== sessionSnapshot.routeGeneration
  ) {
    throw factoryError(
      "a host and session with matching lifecycle identity",
      "mismatched session inputs",
    );
  }
  validateEncoderProfile(options.profile);
  validateResourceProfile(options.resourceProfile);
  if (typeof options.renderRoot !== "function") {
    throw factoryError("a renderRoot function", typeof options.renderRoot);
  }
  if (
    typeof options.source !== "object" ||
    options.source === null ||
    typeof options.source.getSnapshot !== "function" ||
    typeof options.source.render !== "function" ||
    typeof options.source.subscribe !== "function"
  ) {
    throw factoryError("a complete terminal app source", "an incomplete source value");
  }
  return options;
}

function validateEncoderProfile(profile: EncoderProfile): void {
  if (!isRecord(profile) || typeof profile.kind !== "string") {
    throw factoryError("a plain, ANSI, or terminfo encoder profile", "an invalid profile");
  }
  if (profile.kind === "plain") return;
  if (profile.kind === "ansi") {
    if (profile.osc8 !== undefined && typeof profile.osc8 !== "boolean") {
      throw factoryError("an ANSI profile with a boolean osc8 option", "an invalid osc8 option");
    }
    return;
  }
  if (
    profile.kind === "terminfo" &&
    typeof profile.name === "string" &&
    profile.name.length > 0 &&
    profile.name.length <= 128 &&
    !hasControlCharacter(profile.name)
  ) {
    if (profile.osc8 !== undefined && typeof profile.osc8 !== "boolean") {
      throw factoryError("a terminfo profile with a boolean osc8 option", "an invalid osc8 option");
    }
    return;
  }
  throw factoryError("a bounded terminfo profile", "an invalid terminfo profile");
}

function validateResourceProfile(profile: ResourceProfile): void {
  const result = validateContractValue("ResourceProfile", profile);
  if (result.ok) return;
  throw factoryError("a valid ResourceProfile contract", "an invalid resource profile");
}

function isFacadeOptions(
  options: TerminalAppOptions | TerminalAppFactoryOptions<unknown, unknown>,
): options is TerminalAppFactoryOptions<unknown, unknown> {
  return (
    isRecord(options) && ("source" in options || "renderRoot" in options || "session" in options)
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || code === 0x7f)) return true;
  }
  return false;
}

function factoryError(expected: string, received: string): TerminalAppError {
  return new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    expected,
    received,
    "inject a fresh validated host, interaction host, profile, session, and source",
  );
}
