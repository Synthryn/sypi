export type DoctorDiagnosticHealth = "ok" | "warn" | "fail";

export interface DoctorDiagnosticProbe {
  readonly id: string;
  readonly title: string;
  readonly health: DoctorDiagnosticHealth;
  readonly summary: string;
  readonly detail: readonly string[];
}

export interface DoctorDiagnosticReport {
  readonly overall: DoctorDiagnosticHealth;
  readonly generatedAt: number;
  readonly probes: readonly DoctorDiagnosticProbe[];
}

export interface DiagnosticRow {
  readonly id: string;
  readonly title: string;
  readonly severity: DoctorDiagnosticHealth;
  readonly glyph: string;
  readonly label: "ok" | "warning" | "failed";
  readonly summary: string;
  readonly detail: readonly string[];
  readonly nextAction?: string;
}

export interface DiagnosticGroup {
  readonly id: string;
  readonly label: string;
  readonly collapsed: boolean;
  readonly rows: readonly DiagnosticRow[];
}

export interface DiagnosticsWorkspace {
  readonly overall: DoctorDiagnosticHealth;
  readonly generatedAt: number;
  readonly groups: readonly DiagnosticGroup[];
}

const GLYPH: Readonly<Record<DoctorDiagnosticHealth, string>> = {
  ok: "\u{f00c}",
  warn: "\u{f071}",
  fail: "\u{f00d}",
};

const GROUPS: readonly {
  readonly id: string;
  readonly label: string;
  readonly probes: readonly string[];
}[] = [
  {
    id: "runtime",
    label: "runtime",
    probes: ["runtime", "terminal", "profiles", "config", "sandbox"],
  },
  {
    id: "connectivity",
    label: "connectivity",
    probes: ["auth", "cheap-query", "cheap-failures", "mcp"],
  },
  {
    id: "workspace",
    label: "workspace",
    probes: ["gate", "scratch", "codegraph", "roster", "prompt-cache-audit"],
  },
  { id: "optional", label: "optional features", probes: ["extensions", "rtk"] },
];

function label(health: DoctorDiagnosticHealth): DiagnosticRow["label"] {
  if (health === "warn") return "warning";
  if (health === "fail") return "failed";
  return "ok";
}

function nextAction(probe: DoctorDiagnosticProbe): string | undefined {
  return probe.detail.find((line) => line.startsWith("next: "));
}

function row(probe: DoctorDiagnosticProbe): DiagnosticRow {
  const action = nextAction(probe);
  return {
    id: probe.id,
    title: probe.title,
    severity: probe.health,
    glyph: GLYPH[probe.health],
    label: label(probe.health),
    summary: probe.summary,
    detail: probe.detail,
    ...(action === undefined ? {} : { nextAction: action }),
  };
}

/** Convert deterministic doctor facts into Settings Diagnostics content. */
export function diagnosticsWorkspace(report: DoctorDiagnosticReport): DiagnosticsWorkspace {
  const remaining = new Set(report.probes.map((probe) => probe.id));
  const groups = GROUPS.map((group) => {
    const rows = group.probes
      .map((id) => report.probes.find((probe) => probe.id === id))
      .filter((probe): probe is DoctorDiagnosticProbe => probe !== undefined)
      .map((probe) => {
        remaining.delete(probe.id);
        return row(probe);
      });
    return {
      id: group.id,
      label: group.label,
      collapsed: rows.every((item) => item.severity === "ok"),
      rows,
    };
  }).filter((group) => group.rows.length > 0);
  const ungrouped = report.probes.filter((probe) => remaining.has(probe.id)).map(row);
  return {
    overall: report.overall,
    generatedAt: report.generatedAt,
    groups:
      ungrouped.length === 0
        ? groups
        : [
            ...groups,
            {
              id: "other",
              label: "other",
              collapsed: ungrouped.every((item) => item.severity === "ok"),
              rows: ungrouped,
            },
          ],
  };
}
