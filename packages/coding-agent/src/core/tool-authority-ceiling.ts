/**
 * The ceiling: authority a session holds because a parent granted it, never because it asked.
 *
 * A ceiling is inherited through the environment rather than negotiated, so the rules for reading
 * one are worth stating in one place: an unparseable or absent grant is not an error to recover
 * from, it is a session that must be treated as holding the least. Everything here is a pure
 * function of the environment and one ceiling value; who stores the resolved ceiling, and what a
 * rejection against it says, belong to the authority itself.
 */

import type { SessionMode } from "./session-mode.ts";

/** Level a subagent may not exceed. Higher is more autonomous. */
export const POSTURE_ORDER: readonly string[] = ["suggest", "copilot", "autopilot"];

/**
 * What a parent process grants a child. A child never widens this: it may lower each field, never
 * raise one, so authority a parent does not hold cannot appear in a subagent.
 */
export interface AuthorityCeiling {
  /** Tool names the child may call. `undefined` leaves the host's own tool allowlist in charge. */
  readonly tools?: readonly string[];
  /** May this process stand its deciders down for the session. */
  readonly bypassAllowed: boolean;
  /** Highest posture the policy layer may resolve to. One of {@link POSTURE_ORDER}. */
  readonly posture: string;
  /** Whether this session may suppress ordinary approval prompts. */
  readonly autoApproveAllowed: boolean;
  /** Session mode inherited from the owning session at spawn time. */
  readonly initialMode: SessionMode;
}

/** Unrestricted: what a top-level session holds when no parent handed it a ceiling. */
const OWNER_CEILING: AuthorityCeiling = {
  bypassAllowed: true,
  posture: "autopilot",
  autoApproveAllowed: true,
  initialMode: "normal",
};

/**
 * What a subagent gets when its parent published no ceiling. A child that cannot prove what it was
 * granted is treated as granted the least, so a spawn path that forgets to publish fails closed.
 * The empty tool list is the load-bearing part: leaving it off would read as "no restriction" and
 * hand an unproven child every tool the host allows.
 */
const UNDECLARED_CHILD_CEILING: AuthorityCeiling = {
  tools: [],
  bypassAllowed: false,
  posture: "suggest",
  autoApproveAllowed: false,
  initialMode: "normal",
};

/** Environment variable carrying the parent's ceiling to a child process, JSON-encoded. */
export const AUTHORITY_CEILING_ENV = "SYPI_AUTHORITY_CEILING";

/** Marker a spawned subagent carries. Set by the spawning side, read here only to fail closed. */
const SUBAGENT_ENV = "SYPI_SUBAGENT";

function parseCeiling(raw: string): AuthorityCeiling | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const value = parsed as Record<string, unknown>;
  const posture =
    typeof value["posture"] === "string" && POSTURE_ORDER.includes(value["posture"])
      ? value["posture"]
      : "suggest";
  const tools = Array.isArray(value["tools"])
    ? value["tools"].filter((t): t is string => typeof t === "string")
    : undefined;
  const autoApproveAllowed = value["autoApproveAllowed"] === true;
  const requestedMode = value["initialMode"];
  const initialMode: SessionMode =
    requestedMode === "plan" || (requestedMode === "auto" && autoApproveAllowed)
      ? requestedMode
      : "normal";
  return {
    bypassAllowed: value["bypassAllowed"] === true,
    posture,
    autoApproveAllowed,
    initialMode,
    ...(tools === undefined ? {} : { tools }),
  };
}

/**
 * The ceiling this process was started under: the parent's published grant, or - failing that - the
 * least authority when the process is marked a subagent and full authority when it is not.
 */
export function resolveEnvironmentCeiling(): AuthorityCeiling {
  const raw = process.env[AUTHORITY_CEILING_ENV];
  const declared = raw === undefined || raw === "" ? undefined : parseCeiling(raw);
  return declared ?? (process.env[SUBAGENT_ENV] === "1" ? UNDECLARED_CHILD_CEILING : OWNER_CEILING);
}

/** The wanted posture, lowered to the ceiling's. An unrecognized posture on either side is left. */
export function clampPostureWithin(ceilingPosture: string, local: string): string {
  const limit = POSTURE_ORDER.indexOf(ceilingPosture);
  const wanted = POSTURE_ORDER.indexOf(local);
  if (limit === -1 || wanted === -1) return local;
  if (wanted <= limit) return local;
  const clamped = POSTURE_ORDER[limit];
  return clamped === undefined ? local : clamped;
}

/**
 * The JSON grant a child is spawned with. Bypass is never inherited, the posture is already clamped
 * by the caller, and a requested tool list is intersected with this ceiling's - so a child's grant
 * is a subset of the parent's however it is asked for.
 */
export function grantChildCeiling(
  current: AuthorityCeiling,
  posture: string,
  sessionMode: SessionMode,
  tools?: readonly string[],
): string {
  const autoApproveAllowed = current.autoApproveAllowed && sessionMode === "auto";
  const granted: AuthorityCeiling = {
    bypassAllowed: false,
    posture,
    autoApproveAllowed,
    initialMode: sessionMode === "auto" && !autoApproveAllowed ? "normal" : sessionMode,
    ...(tools === undefined
      ? current.tools === undefined
        ? {}
        : { tools: current.tools }
      : {
          tools:
            current.tools === undefined
              ? tools
              : tools.filter((tool) => current.tools?.includes(tool)),
        }),
  };
  return JSON.stringify(granted);
}
