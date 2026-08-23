import type { ComponentTestViewport } from "./component-renderer-types.ts";

export const DEFAULT_COMPONENT_TEST_VIEWPORT: ComponentTestViewport = Object.freeze({
  columns: 80,
  rows: 24,
});

export const DEFAULT_COMPONENT_TEST_ROUTE_GENERATION = "1";

export function checkedViewport(viewport: ComponentTestViewport): ComponentTestViewport {
  if (!isViewport(viewport)) throw new Error("viewport must contain positive integer dimensions");
  return Object.freeze({ columns: viewport.columns, rows: viewport.rows });
}

export function isViewport(value: unknown): value is ComponentTestViewport {
  if (!isRecord(value)) return false;
  return (
    typeof value.columns === "number" &&
    Number.isSafeInteger(value.columns) &&
    value.columns > 0 &&
    typeof value.rows === "number" &&
    Number.isSafeInteger(value.rows) &&
    value.rows > 0
  );
}

export function isNodeId(value: bigint): boolean {
  return typeof value === "bigint" && value >= 0n && value <= 18_446_744_073_709_551_615n;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
