import { renderResponsiveSurface, type ResponsivePrimitiveInput } from "@sytui/primitives";
import type { ContractResult } from "@sytui/spec";

import { primitiveIdForTarget, shellPrimitives } from "./shell-primitives.js";
import type { ShellSnapshot, ShellTarget } from "./shell.js";

export interface ShellRender {
  readonly kind: "sytui-shell";
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly mode: "stacked" | "split";
  readonly lines: readonly string[];
  readonly focusedTarget: ShellTarget;
  readonly variants: Readonly<Record<string, string>>;
}

export function renderShell(
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  state: ShellSnapshot,
): ContractResult<ShellRender> {
  if (!isViewport(viewport)) return invalidViewport(viewport);
  const primitives = shellPrimitives(state);
  const variants = renderVariants(primitives, viewport, state);
  if (!variants.ok) return variants;
  const wide = viewport.columns >= 40;
  const renderedLines = wide
    ? splitLines(viewport, state, primitives)
    : stackedLines(viewport, primitives);
  if (!renderedLines.ok) return renderedLines;
  return {
    ok: true,
    value: Object.freeze({
      kind: "sytui-shell",
      viewport: Object.freeze({ ...viewport }),
      mode: wide ? "split" : "stacked",
      lines: Object.freeze(renderedLines.value.slice(0, viewport.rows)),
      focusedTarget: state.target,
      variants: variants.value,
    }),
  };
}

function stackedLines(
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  primitives: readonly ResponsivePrimitiveInput[],
): ContractResult<readonly string[]> {
  const rendered = renderPrimitives(primitives, viewport);
  if (!rendered.ok) return rendered;
  return {
    ok: true,
    value: Object.freeze(
      rendered.value.flatMap((entry) => entry.lines.map((line) => fit(line, viewport.columns))),
    ),
  };
}

function splitLines(
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  state: ShellSnapshot,
  primitives: readonly ResponsivePrimitiveInput[],
): ContractResult<readonly string[]> {
  const navbar = renderPrimitives(
    primitives.filter((primitive) => primitive.kind === "navbar"),
    viewport,
  );
  const sidebarWidth = Math.max(12, Math.floor(viewport.columns * 0.24));
  const mainWidth = viewport.columns - sidebarWidth - 1;
  const sidebar = renderPrimitives(
    primitives.filter((primitive) => primitive.kind === "sidebar"),
    { columns: sidebarWidth, rows: viewport.rows },
  );
  const main = renderPrimitives(
    primitives.filter((primitive) => primitive.kind !== "navbar" && primitive.kind !== "sidebar"),
    { columns: mainWidth, rows: viewport.rows },
  );
  if (!navbar.ok) return navbar;
  if (!sidebar.ok) return sidebar;
  if (!main.ok) return main;
  const lines = navbar.value.flatMap((entry) =>
    entry.lines.map((line) => fit(line, viewport.columns)),
  );
  const divider = fit(
    `${"-".repeat(Math.max(1, sidebarWidth))}+${"-".repeat(Math.max(1, mainWidth))}`,
    viewport.columns,
  );
  lines.push(divider);
  const sideLines = sidebar.value.flatMap((entry) => entry.lines);
  const mainLines = main.value.flatMap((entry) => entry.lines);
  const contentRows = Math.max(sideLines.length, mainLines.length);
  for (let row = 0; row < contentRows; row += 1) {
    const left = fit(lineOrEmpty(sideLines, row), sidebarWidth);
    const right = fit(lineOrEmpty(mainLines, row), mainWidth);
    lines.push(`${left.padEnd(sidebarWidth, " ")}|${right.padEnd(mainWidth, " ")}`);
  }
  if (state.dialog.open) lines.push(fit("[modal] enter confirm  esc close", viewport.columns));
  return { ok: true, value: Object.freeze(lines) };
}

interface RenderedPrimitive {
  readonly kind: ResponsivePrimitiveInput["kind"];
  readonly lines: readonly string[];
  readonly variant: string;
}

function renderPrimitives(
  primitives: readonly ResponsivePrimitiveInput[],
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): ContractResult<readonly RenderedPrimitive[]> {
  const rendered: RenderedPrimitive[] = [];
  for (const primitive of primitives) {
    const result = renderResponsiveSurface({
      sessionGeneration: 1n,
      revision: 1n,
      viewport,
      primitives: [primitive],
      focusedId: null,
      profile: { ascii: true, noColor: true, motion: "none" },
    });
    if (!result.ok) return result;
    const output = result.value.primitives[0];
    if (output === undefined) return invalidSurface();
    rendered.push(
      Object.freeze({
        kind: output.kind,
        lines: Object.freeze([...output.lines]),
        variant: output.variant,
      }),
    );
  }
  return { ok: true, value: Object.freeze(rendered) };
}

function renderVariants(
  primitives: readonly ResponsivePrimitiveInput[],
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  state: ShellSnapshot,
): ContractResult<Readonly<Record<string, string>>> {
  const rendered = renderPrimitives(primitives, viewport);
  if (!rendered.ok) return rendered;
  const entries: Array<readonly [string, string]> = rendered.value.map((entry) => [
    entry.kind,
    entry.variant,
  ]);
  entries.push(["focus", state.target]);
  entries.push(["focus-id", String(primitiveIdForTarget(state.target))]);
  return { ok: true, value: Object.freeze(Object.fromEntries(entries)) };
}

function fit(value: string, columns: number): string {
  if (value.length <= columns) return value;
  return `${value.slice(0, Math.max(0, columns - 1))}~`;
}

function lineOrEmpty(lines: readonly string[], index: number): string {
  const line = lines.at(index);
  if (line === undefined) return "";
  return line;
}

function isViewport(value: Readonly<{ readonly columns: number; readonly rows: number }>): boolean {
  return (
    Number.isSafeInteger(value.columns) &&
    Number.isSafeInteger(value.rows) &&
    value.columns >= 1 &&
    value.rows >= 1 &&
    value.columns <= 32_768 &&
    value.rows <= 32_768
  );
}

function invalidViewport(
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): ContractResult<never> {
  return {
    ok: false,
    error: {
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "schema.validate",
      severity: "error",
      retryability: "after-correction",
      terminalOutcome: "rejected",
      contractId: "sytui.shell",
      contractRevision: "0.2",
      instanceId: null,
      generation: null,
      correlationId: null,
      traceId: null,
      cause: null,
      expected: ["a positive terminal viewport"],
      received: [`${viewport.columns}x${viewport.rows}`],
      remedy: "render with positive columns and rows within the terminal limit",
    },
  };
}

function invalidSurface(): ContractResult<never> {
  return invalidViewport({ columns: 0, rows: 0 });
}
