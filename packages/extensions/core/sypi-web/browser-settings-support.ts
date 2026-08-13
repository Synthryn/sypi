import { join } from "node:path";

import type { ThemeColor } from "@synthryn/sypi-coding-agent/extension-api";
import { wrapTextWithAnsi } from "@synthryn/sypi-tui";

import type { BrowserRuntimeDefinition } from "./browser-catalog.ts";
import type {
  BrowserInstallProgress,
  BrowserRuntimeManager,
  BrowserRuntimeStatus,
} from "./browser-install.ts";

export type Fg = (color: ThemeColor, text: string) => string;
export type BoardMode = "browse" | "confirm-install" | "confirm-remove" | "working" | "result";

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

interface BrowserDetailLineOptions {
  readonly fg: Fg;
  readonly manager: BrowserRuntimeManager;
  readonly runtime: BrowserRuntimeDefinition;
  readonly status: BrowserRuntimeStatus;
  readonly width: number;
}

export function browserDetailLines(options: BrowserDetailLineOptions): string[] {
  const { fg, manager, runtime, status, width } = options;
  const artifact = status.artifact;
  const facts = [
    fg("accent", runtime.label),
    runtime.summary,
    `status: ${stateLabel(status)}`,
    `source: ${runtime.kind}`,
    `engine: ${runtime.engine}`,
    `license: ${runtime.license}`,
    ...(runtime.version === undefined ? [] : [`version: ${runtime.version}`]),
    ...(status.executable === undefined ? [] : [`executable: ${status.executable}`]),
    ...(artifact === undefined ? [] : [`download: ${formatBytes(artifact.downloadBytes)}`]),
    ...(artifact?.installedBytes === undefined
      ? []
      : [`installed size: ${formatBytes(artifact.installedBytes)}`]),
    ...(runtime.kind === "managed"
      ? [`install location: ${installLocation(manager, runtime)}`]
      : []),
    ...(runtime.id === "chrome-headless-shell"
      ? ["install uses the system zip extractor; Linux system libraries are not bundled"]
      : []),
    ...(runtime.id === "lightpanda"
      ? [
          "experimental beta; incomplete Web API coverage",
          "SyPi sets LIGHTPANDA_DISABLE_TELEMETRY=true on every run",
        ]
      : []),
    ...(runtime.id === "crawl4ai"
      ? ["SyPi never downloads its Python package or Playwright browser"]
      : []),
    ...(status.detail === undefined ? [] : [status.detail]),
  ];
  return facts.flatMap((line) => wrapTextWithAnsi(line, Math.max(1, width)));
}

interface BrowserActionLineOptions {
  readonly confirmAction: 0 | 1;
  readonly controllerActive: boolean;
  readonly fg: Fg;
  readonly manager: BrowserRuntimeManager;
  readonly mode: BoardMode;
  readonly progress: BrowserInstallProgress | undefined;
  readonly result: string;
  readonly runtime: BrowserRuntimeDefinition;
  readonly status: BrowserRuntimeStatus;
  readonly width: number;
}

export function browserActionLines(options: BrowserActionLineOptions): string[] {
  const { fg, mode, runtime, status, width } = options;
  if (mode === "confirm-install" || mode === "confirm-remove") {
    const verb = mode === "confirm-install" ? "download and install" : "remove";
    const warning =
      mode === "confirm-install"
        ? `${verb} ${runtime.label} ${runtime.version ?? ""}? License: ${runtime.license}. Download: ${status.artifact === undefined ? "unavailable" : formatBytes(status.artifact.downloadBytes)}. Install location: ${installLocation(options.manager, runtime)}. The fixed archive is SHA-256 verified before use.${runtime.experimental === true ? " Experimental runtime." : ""}`
        : `${verb} ${runtime.label} from ${installLocation(options.manager, runtime)}?`;
    const actions = `${options.confirmAction === 0 ? ">" : " "} confirm    ${options.confirmAction === 1 ? ">" : " "} cancel`;
    return [
      ...wrapTextWithAnsi(fg("warning", warning), width),
      ...wrapTextWithAnsi(fg("accent", actions), width),
      ...wrapTextWithAnsi(fg("dim", "up/down choose · enter confirm · esc cancel"), width),
    ];
  }
  if (mode === "working") {
    const progress = options.progress;
    if (progress === undefined) {
      return options.controllerActive ? ["working...", fg("dim", "esc cancel")] : ["working..."];
    }
    const percent = Math.floor((progress.receivedBytes / progress.totalBytes) * 100);
    return [
      ...wrapTextWithAnsi(
        `${progress.stage}: ${Math.min(100, percent)}% (${formatBytes(progress.receivedBytes)} / ${formatBytes(progress.totalBytes)})`,
        width,
      ),
      fg("dim", "esc cancel"),
    ];
  }
  if (mode === "result") {
    return [...wrapTextWithAnsi(options.result, width), fg("dim", "enter/esc continue")];
  }
  return wrapTextWithAnsi(
    fg(
      "dim",
      "up/down move · enter action · space enable · shift+up/down order · r remove · tab details · esc back · click/wheel",
    ),
    width,
  );
}
