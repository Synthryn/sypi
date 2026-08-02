import { GLYPH } from "./render.ts";
import type { DoctorReport, DoctorSeams, Health, ProbeResult } from "./probes.ts";
import { buildReport } from "./probes.ts";

export interface DiagnosticRow {
  readonly id: string;
  readonly title: string;
  readonly severity: Health;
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
  readonly overall: Health;
  readonly generatedAt: number;
  readonly groups: readonly DiagnosticGroup[];
}

const GROUPS: readonly {
  readonly id: string;
  readonly label: string;
  readonly probes: readonly string[];
}[] = [
  { id: "runtime", label: "Runtime", probes: ["runtime", "profiles", "config", "sandbox"] },
  {
    id: "connectivity",
    label: "Connectivity",
    probes: ["auth", "cheap-query", "cheap-failures", "mcp"],
  },
  { id: "workspace", label: "Workspace", probes: ["gate", "scratch", "codegraph", "roster"] },
  { id: "optional", label: "Optional features", probes: ["extensions", "rtk"] },
];

function label(health: Health): DiagnosticRow["label"] {
  if (health === "warn") return "warning";
  if (health === "fail") return "failed";
  return "ok";
}

function nextAction(probe: ProbeResult): string | undefined {
  return probe.detail.find((line) => line.startsWith("next: "));
}

function row(probe: ProbeResult): DiagnosticRow {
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
export function diagnosticsWorkspace(report: DoctorReport): DiagnosticsWorkspace {
  const remaining = new Set(report.probes.map((probe) => probe.id));
  const groups = GROUPS.map((group) => {
    const rows = group.probes
      .map((id) => report.probes.find((probe) => probe.id === id))
      .filter((probe): probe is ProbeResult => probe !== undefined)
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
              label: "Other",
              collapsed: ungrouped.every((item) => item.severity === "ok"),
              rows: ungrouped,
            },
          ],
  };
}

/** Explicit recheck seam. Building this workspace never writes or repairs state. */
export function recheckDiagnostics(seams: DoctorSeams): DiagnosticsWorkspace {
  return diagnosticsWorkspace(buildReport(seams));
}
