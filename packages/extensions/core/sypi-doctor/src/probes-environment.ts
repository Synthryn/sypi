/**
 * sypi-doctor/probes-environment — environment/runtime domain: identity,
 * cwd, and profile facts always shown; which extension packages and agents
 * are loaded; and the parse health of profile/state files that the runtime
 * otherwise self-heals silently.
 */
import type { GateDescriptor, Profile } from "@synthryn/sypi-coding-agent/extension-api";
import type { Health, ProbeResult, StateHealth } from "./probes-shared.ts";

/** Read-only runtime facts shown even when every check is healthy. */
export interface RuntimeFacts {
  readonly identity: string;
  readonly version: string;
  readonly cwd: string;
  readonly activeProfile: string;
  readonly statePath: string;
}

/** Roster status produced from the same read-only lint used at session start. */
export interface RosterSnapshot {
  readonly agents: number;
  readonly issues: readonly string[];
  /** Undefined means the host did not expose its live tool list. */
  readonly toolNames: readonly string[] | undefined;
  /** Whether the host resolved the roster through the launch policy. */
  readonly launchChecked?: boolean;
  /** Launch-policy reasons for roles that cannot currently start. */
  readonly launchIssues?: readonly string[];
}

export type TerminalColorDepth = "none" | "truecolor" | "256color" | "16color";

/** Terminal hints that explain why a theme may be rendered as terminal defaults. */
export interface TerminalEnvironment {
  readonly colorDepth: TerminalColorDepth;
  readonly noColor: boolean;
  readonly kitty: boolean;
  readonly tty: boolean;
  readonly term: string;
  readonly colorTerm: string;
  readonly termProgram: string;
}

/** Read terminal capability hints without probing or changing the terminal. */
export function readTerminalEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  tty: boolean = process.stdout.isTTY ?? false,
): TerminalEnvironment {
  const term = environment["TERM"]?.toLowerCase() ?? "";
  const colorTerm = environment["COLORTERM"]?.toLowerCase() ?? "";
  const termProgram = environment["TERM_PROGRAM"]?.toLowerCase() ?? "";
  const kitty =
    environment["KITTY_WINDOW_ID"] !== undefined ||
    termProgram === "kitty" ||
    term.includes("kitty");
  const trueColor =
    kitty || colorTerm === "truecolor" || colorTerm === "24bit" || term.endsWith("-direct");
  const noColor = environment["NO_COLOR"] !== undefined && environment["NO_COLOR"] !== "";
  const colorDepth: TerminalColorDepth = noColor
    ? "none"
    : trueColor
      ? "truecolor"
      : term.includes("256color")
        ? "256color"
        : "16color";
  return { colorDepth, noColor, kitty, tty, term, colorTerm, termProgram };
}

function terminalName(environment: TerminalEnvironment): string {
  if (environment.kitty) return "kitty";
  if (environment.termProgram !== "") return environment.termProgram;
  if (environment.term !== "") return environment.term;
  return "unknown terminal";
}

function terminalHint(value: string): string {
  return value === "" ? "unset" : value;
}

/** Explain environment-level color failures and give the user a safe next command. */
export function probeTerminal(environment: TerminalEnvironment): ProbeResult {
  const detail: string[] = [];
  let health: Health = "ok";
  const warn = (): void => {
    health = "warn";
  };

  if (environment.noColor) {
    warn();
    detail.push("NO_COLOR is active; any non-empty value, including 0, disables colors");
    detail.push(
      "next: relaunch with NO_COLOR removed, for example env -u NO_COLOR sypi (or prefix your usual launch command)",
    );
  }
  if (environment.colorDepth === "16color") {
    warn();
    detail.push(
      "terminal advertises only 16-color output; rich themes may collapse to its palette",
    );
    detail.push(
      environment.term === "dumb"
        ? "next: fix the terminal launcher so it exports its real TERM value, then relaunch"
        : "next: check TERM and COLORTERM; Kitty should expose TERM=xterm-kitty or KITTY_WINDOW_ID",
    );
  }
  if (environment.term === "dumb") {
    warn();
    detail.push("TERM=dumb does not advertise rich terminal capabilities");
  }
  if (!environment.tty) {
    warn();
    detail.push("stdout is not a TTY; redirected output cannot show the interactive color path");
    detail.push("next: run /doctor directly in the terminal, without piping or redirection");
  }

  const hints =
    health === "ok"
      ? []
      : [
          `hints: TERM=${terminalHint(environment.term)} · COLORTERM=${terminalHint(environment.colorTerm)} · TERM_PROGRAM=${terminalHint(environment.termProgram)}`,
        ];
  return {
    id: "terminal",
    title: "terminal colors",
    health,
    summary: `${terminalName(environment)} · ${environment.colorDepth} · ${environment.tty ? "tty" : "not a tty"}`,
    detail: [...hints, ...detail],
  };
}

// ---------------------------------------------------------------------------
// always-visible runtime facts, extensions, roster, and live tools
// ---------------------------------------------------------------------------

export function probeRuntime(runtime: RuntimeFacts): ProbeResult {
  return {
    id: "runtime",
    title: "runtime",
    health: "ok",
    summary: `${runtime.identity} ${runtime.version} · cwd ${runtime.cwd} · profile ${runtime.activeProfile} · state ${runtime.statePath}`,
    detail: [],
  };
}

export function probeExtensions(names: readonly string[] | undefined): ProbeResult {
  if (names === undefined) {
    return {
      id: "extensions",
      title: "extension packages",
      health: "warn",
      summary: "installed extension packages could not be read",
      detail: ["next: verify the installed extensions directory is readable"],
    };
  }
  return {
    id: "extensions",
    title: "extension packages",
    health: "ok",
    summary: `sypi-doctor loaded · ${names.length} extension package${names.length === 1 ? "" : "s"} installed`,
    detail: [],
  };
}

export function probeRoster(snapshot: RosterSnapshot): ProbeResult {
  const launchIssues = snapshot.launchIssues ?? [];
  const launchDetail =
    snapshot.launchChecked !== true
      ? []
      : launchIssues.length === 0
        ? ["launch policy resolves the loaded roster"]
        : ["launch policy cannot start every loaded role", ...launchIssues];
  const issueCount = snapshot.issues.length + launchIssues.length;
  const toolSummary =
    snapshot.toolNames === undefined
      ? "live tool list unavailable"
      : `${snapshot.toolNames.length} live tool${snapshot.toolNames.length === 1 ? "" : "s"}`;
  if (snapshot.toolNames === undefined) {
    return {
      id: "roster",
      title: "agent roster",
      health: "warn",
      summary: `${snapshot.agents} agent definitions · ${toolSummary}`,
      detail: [
        ...launchDetail,
        "next: update the host so /doctor can inspect live tool availability",
      ],
    };
  }
  if (issueCount === 0) {
    return {
      id: "roster",
      title: "agent roster",
      health: "ok",
      summary: `${snapshot.agents} agent definition${snapshot.agents === 1 ? "" : "s"} · ${toolSummary}`,
      detail: launchDetail,
    };
  }
  return {
    id: "roster",
    title: "agent roster",
    health: "warn",
    summary: `${issueCount} roster problem${issueCount === 1 ? "" : "s"} across ${snapshot.agents} agent definitions`,
    detail: [
      ...snapshot.issues,
      ...launchDetail,
      "next: correct the named roster tool or profile, then run /doctor again",
    ],
  };
}

// ---------------------------------------------------------------------------
// profile / state parse health (silent self-heal fragility)
// ---------------------------------------------------------------------------

export function probeProfiles(
  profileNames: readonly string[],
  readProfileByName: (name: string) => Profile | undefined,
  stateHealth: StateHealth,
): ProbeResult {
  const bad = profileNames.filter((name) => readProfileByName(name) === undefined);
  const stateCorrupt = stateHealth === "corrupt";
  const health: Health = stateCorrupt || bad.length > 0 ? "fail" : "ok";
  const stateLine =
    stateHealth === "ok"
      ? "state.json parses"
      : stateHealth === "absent"
        ? "state.json absent (first run)"
        : "state.json CORRUPT — a live setting may be masked by last-known-good";
  const detail = [
    stateLine,
    ...(stateCorrupt
      ? ["next: repair state.json, or remove it to return to the default profile"]
      : []),
    ...bad.map((name) => `profile "${name}" fails to parse/validate — next: repair or remove it`),
  ];
  const summary = stateCorrupt
    ? "state.json corrupt"
    : bad.length > 0
      ? `${bad.length} profile(s) corrupt of ${profileNames.length}`
      : `${profileNames.length} profile(s) parse cleanly`;
  return { id: "profiles", title: "profile / state parse", health, summary, detail };
}

// ---------------------------------------------------------------------------
// verification gate discovery
// ---------------------------------------------------------------------------

export function probeGate(gate: GateDescriptor): ProbeResult {
  return {
    id: "gate",
    title: "verification gate",
    health: gate.found ? "ok" : "warn",
    summary: gate.found
      ? gate.commands.map((c) => c.label).join(" && ")
      : "no gate discovered — done-verification degrades",
    detail: gate.found ? [gate.reason] : [gate.reason, "next: add a check script for this project"],
  };
}
