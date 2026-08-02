import type { ExtensionCommandContext } from "@synthryn/sypi-coding-agent";
import { mountBoard } from "../../core/tui/board.ts";
import { surfaceComponent } from "../../core/tui/shell/mount.ts";
import { ListSurface, type SurfaceItem } from "../../core/tui/shell/surface.ts";
import { span, type StyledText } from "../../core/tui/span.ts";
import type { DoctorSeams, Health } from "./probes.ts";
import { recheckDiagnostics, type DiagnosticGroup, type DiagnosticsWorkspace } from "./settings.ts";

const LEGEND = "up/down or wheel move  enter/click inspect  esc close";

function severityRole(severity: Health): "success" | "warning" | "error" {
  if (severity === "fail") return "error";
  if (severity === "warn") return "warning";
  return "success";
}

function groupSeverity(group: DiagnosticGroup): Health {
  if (group.rows.some((row) => row.severity === "fail")) return "fail";
  if (group.rows.some((row) => row.severity === "warn")) return "warn";
  return "ok";
}

function groupSummary(group: DiagnosticGroup): StyledText[] {
  const affected = group.rows.filter((row) => row.severity !== "ok");
  if (affected.length === 0) return [span("success", `ok - ${group.rows.length} checks`)];
  return affected.map((row) => [
    span(severityRole(row.severity), `${row.glyph} ${row.label}: `),
    row.summary,
  ]);
}

function groupDetail(group: DiagnosticGroup): (width: number) => StyledText[] {
  return (_width) =>
    group.rows.flatMap((row) => [
      [span(severityRole(row.severity), `${row.glyph} ${row.label}: `), row.title],
      `  ${row.summary}`,
      ...row.detail.map((line) => `  ${line}`),
      ...(row.nextAction === undefined ? [] : [`  ${row.nextAction}`]),
    ]);
}

/** Build Settings Diagnostics entries from the doctor package's read-only facts. */
export function diagnosticsItems(workspace: DiagnosticsWorkspace): SurfaceItem[] {
  return workspace.groups.map((group) => {
    const severity = groupSeverity(group);
    return {
      header: [span(severityRole(severity), `${group.label} - ${severity}`)],
      summary: groupSummary(group),
      detail: groupDetail(group),
      hint: "enter/click inspect",
    };
  });
}

/** Open the source-owned Settings Diagnostics workspace. It only rechecks read-only facts. */
export function openDiagnosticsWorkspace(
  ctx: ExtensionCommandContext,
  seamsFor: (cwd: string, toolNames?: readonly string[]) => DoctorSeams,
  toolNames: readonly string[] | undefined,
): Promise<void> {
  return mountBoard<void>(
    ctx,
    (done, host) => {
      const recheckItem: SurfaceItem = {
        header: span("accent", "Recheck diagnostics"),
        summary: ["read the current runtime facts again; no configuration is changed"],
        detail: () => ["enter or click to recheck"],
        hint: "enter/click recheck",
      };
      const buildItems = (): SurfaceItem[] => [
        recheckItem,
        ...diagnosticsItems(recheckDiagnostics(seamsFor(ctx.cwd, toolNames))),
      ];
      let refresh: (() => void) | undefined;
      const surface = new ListSurface({
        id: "settings-diagnostics",
        pointer: "full",
        fg: host.fg,
        emptyState: "no diagnostic facts available - run doctor again",
        onActivate: (index) => {
          if (index === 0) refresh?.();
        },
        onCancel: done,
      });
      refresh = (): void => {
        surface.setItems(buildItems());
        host.requestRender();
      };
      surface.setItems(buildItems());
      return surfaceComponent(surface);
    },
    { height: "full", title: "Settings · Diagnostics", legend: () => [LEGEND] },
  );
}
