export const GLYPH = {
  ok: "\u{f00c}",
  warn: "\u{f071}",
  fail: "\u{f00d}",
};
/**
 * Render a report as a glyph-prefixed block. Healthy probes are folded into
 * four scan groups, preserving runtime facts without flooding a clean report;
 * warn/fail probes keep their full title + detail lines.
 */
export function renderReport(report) {
  const lines = [`${GLYPH[report.overall]} sypi doctor — ${report.overall.toUpperCase()}`];
  for (const probe of report.probes) {
    if (probe.health === "ok") continue;
    lines.push(`${GLYPH[probe.health]} ${probe.title}: ${probe.summary}`);
    for (const detail of probe.detail) lines.push(`    ${detail}`);
  }
  const groups = [
    { label: "runtime", ids: ["runtime", "profiles", "config", "sandbox"] },
    { label: "capabilities", ids: ["extensions", "roster", "rtk", "mcp"] },
    { label: "providers", ids: ["auth", "cheap-query", "cheap-failures"] },
    { label: "workspace", ids: ["gate", "scratch", "codegraph", "prompt-cache-audit"] },
  ];
  for (const group of groups) {
    const summaries = report.probes
      .filter((probe) => probe.health === "ok" && group.ids.includes(probe.id))
      .map((probe) => probe.summary);
    if (summaries.length > 0) lines.push(`${GLYPH.ok} ${group.label}: ${summaries.join(" · ")}`);
  }
  return lines.join("\n");
}
const APPROVAL_POSTURES = new Set(["suggest", "copilot", "autopilot"]);
const SANDBOX_MODES = new Set(["off", "shadow", "enforce"]);
const CONFIG_VALUE_RULES = [
  {
    block: "approval",
    key: "posture",
    accepts: (v) => inSet(APPROVAL_POSTURES, v),
    expected: "suggest|copilot|autopilot",
    fallback: '"suggest"',
  },
  {
    block: "sandbox",
    key: "mode",
    accepts: (v) => inSet(SANDBOX_MODES, v),
    expected: "off|shadow|enforce",
    fallback: '"off"',
  },
  {
    block: "loopguard",
    key: "budgetUsd",
    accepts: isPositiveNumber,
    expected: "a positive number (USD)",
    fallback: "off (no spend cap)",
  },
  {
    block: "plan",
    key: "minSteps",
    accepts: isNonNegativeInteger,
    expected: "a non-negative integer",
    fallback: "3",
  },
  {
    block: "scratch",
    key: "ttlDays",
    accepts: isPositiveNumber,
    expected: "a positive number of days",
    fallback: "7",
  },
];
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function inSet(set, value) {
  return typeof value === "string" && set.has(value);
}
function isPositiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
function isNonNegativeInteger(value) {
  return (
    typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
  );
}
function renderValue(value) {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
function collectBadValues(raw) {
  const findings = [];
  for (const rule of CONFIG_VALUE_RULES) {
    const block = raw[rule.block];
    const value = isRecord(block) ? block[rule.key] : undefined;
    if (value !== undefined && !rule.accepts(value)) {
      findings.push(
        `${rule.block}.${rule.key} = ${renderValue(value)} is invalid (expected ${rule.expected}) — using default ${rule.fallback}`,
      );
    }
  }
  return findings;
}
function isDanglingRef(name, known) {
  return known !== undefined && known.length > 0 && !known.includes(name);
}
function stringEntries(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
}
function collectDanglingRefs(raw, resources) {
  const findings = [];
  const permissions = raw["permissions"];
  if (
    typeof permissions === "string" &&
    permissions !== "" &&
    isDanglingRef(permissions, resources.rulesets)
  ) {
    findings.push(
      `permissions ruleset "${permissions}" not found (sypi/permissions/${permissions}.jsonl) — commands fall through to ask`,
    );
  }
  const theme = raw["theme"];
  if (typeof theme === "string" && theme !== "" && isDanglingRef(theme, resources.themes)) {
    findings.push(
      `theme "${theme}" not found (sypi/themes/${theme}.json) — statusline uses the default theme`,
    );
  }
  const gate = raw["extensions"];
  if (isRecord(gate)) {
    for (const entry of stringEntries(gate["enabled"])) {
      if (isDanglingRef(entry, resources.extensions))
        findings.push(`extensions.enabled "${entry}" — no such extension (typo? it never loads)`);
    }
    for (const entry of stringEntries(gate["disabled"])) {
      if (isDanglingRef(entry, resources.extensions))
        findings.push(
          `extensions.disabled "${entry}" — no such extension (typo? disables nothing)`,
        );
    }
  }
  return findings;
}
function configSummary(bad, dangling, unknown) {
  const parts = [];
  if (bad > 0) parts.push(`${bad} bad value(s)`);
  if (dangling > 0) parts.push(`${dangling} dangling reference(s)`);
  if (unknown > 0) parts.push(`${unknown} unknown key(s)`);
  return parts.length === 0 ? "all settings valid" : parts.join(", ");
}
export function probeConfig(raw, resources, knownProfileKeys) {
  if (raw === undefined)
    return {
      id: "config",
      title: "profile config",
      health: "ok",
      summary: "no active profile file to validate",
      detail: [],
    };
  const badValues = collectBadValues(raw);
  const dangling = collectDanglingRefs(raw, resources);
  const unknownKeys = Object.keys(raw)
    .filter((key) => !knownProfileKeys.has(key))
    .map(
      (key) =>
        `unknown key "${key}" — not a known profile setting (typo? ignored, forward-compatible)`,
    );
  // Unknown keys count toward "warn" too (never "fail" — the README's promise
  // that they never fail the report) so their detail lines actually render:
  // renderReport skips the detail block entirely for an "ok" probe, folding it
  // into a one-line summary that names a count but never the offending key.
  const health = badValues.length + dangling.length + unknownKeys.length > 0 ? "warn" : "ok";
  return {
    id: "config",
    title: "profile config",
    health,
    summary: configSummary(badValues.length, dangling.length, unknownKeys.length),
    detail: [...badValues, ...dangling, ...unknownKeys],
  };
}
