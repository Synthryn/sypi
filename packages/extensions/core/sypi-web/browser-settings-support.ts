import { join } from "node:path";

import type { ThemeColor } from "@synthryn/sypi-coding-agent/extension-api";

import type { BrowserRuntimeDefinition } from "./browser-catalog.ts";
import type { BrowserRuntimeManager, BrowserRuntimeStatus } from "./browser-install.ts";

export function formatBytes(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return `${mib < 10 ? mib.toFixed(1) : Math.round(mib)} MiB`;
}

export function stateLabel(status: BrowserRuntimeStatus): string {
  switch (status.state) {
    case "ready":
      return "ready";
    case "not-installed":
      return "download available";
    case "not-found":
      return "not found";
    case "external-missing":
      return "user-managed, not found";
    case "unsupported":
      return "unsupported";
    case "blocked":
      return "security blocked";
  }
}

export function stateColor(status: BrowserRuntimeStatus): ThemeColor {
  if (status.state === "ready") return "success";
  if (status.state === "not-installed") return "accent";
  if (status.state === "blocked") return "error";
  return "warning";
}

export function installLocation(
  manager: BrowserRuntimeManager,
  runtime: BrowserRuntimeDefinition,
): string {
  return runtime.version === undefined
    ? manager.root
    : join(manager.root, runtime.id, runtime.version);
}

export function fitLines(lines: readonly string[], rows: number): string[] {
  if (rows <= 0) return [];
  if (lines.length <= rows) return [...lines];
  if (rows === 1) return [lines[0] ?? ""];
  return [...lines.slice(0, rows - 1), "..."];
}
