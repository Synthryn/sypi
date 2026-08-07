// ---------------------------------------------------------------------------
// always-visible runtime facts, extensions, roster, and live tools
// ---------------------------------------------------------------------------
export function probeRuntime(runtime) {
  return {
    id: "runtime",
    title: "runtime",
    health: "ok",
    summary: `${runtime.identity} ${runtime.version} · cwd ${runtime.cwd} · profile ${runtime.activeProfile} · state ${runtime.statePath}`,
    detail: [],
  };
}
export function probeExtensions(names) {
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
export function probeRoster(snapshot) {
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
      detail: ["next: update the host so /doctor can inspect live tool availability"],
    };
  }
  if (snapshot.issues.length === 0) {
    return {
      id: "roster",
      title: "agent roster",
      health: "ok",
      summary: `${snapshot.agents} agent definition${snapshot.agents === 1 ? "" : "s"} · ${toolSummary}`,
      detail: [],
    };
  }
  return {
    id: "roster",
    title: "agent roster",
    health: "warn",
    summary: `${snapshot.issues.length} roster problem${snapshot.issues.length === 1 ? "" : "s"} across ${snapshot.agents} agent definitions`,
    detail: [
      ...snapshot.issues,
      "next: correct the named roster tool or profile, then run /doctor again",
    ],
  };
}
// ---------------------------------------------------------------------------
// profile / state parse health (silent self-heal fragility)
// ---------------------------------------------------------------------------
export function probeProfiles(profileNames, readProfileByName, stateHealth) {
  const bad = profileNames.filter((name) => readProfileByName(name) === undefined);
  const stateCorrupt = stateHealth === "corrupt";
  const health = stateCorrupt || bad.length > 0 ? "fail" : "ok";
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
export function probeGate(gate) {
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
