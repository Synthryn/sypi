import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import { isPagePath, type Configuration, type Viewport } from "./config.ts";
import { Refusal } from "./detect.ts";
import { INSTALL_HINT, type Engine, type Shot } from "./shots.ts";
import type { DevServer } from "./server.ts";

/** How pictures can be taken, in words for the panel and for refusals. */
export function captureNote(
  config: Configuration,
  engine: Engine | undefined,
  tools: boolean,
): string {
  if (config.capture === "off") return "Screenshots are turned off (capture setting).";
  if (engine) return `Pictures are taken with ${engine.name}, headless.`;
  if (tools)
    return `No local browser is used: the agent takes pictures with ${config.browserOpenTool} and ${config.browserShotTool}.`;
  return config.capture === "browser"
    ? `The browser package's tools (${config.browserOpenTool}, ${config.browserShotTool}) are not installed: install it, or set capture to auto.`
    : `No browser to take pictures with. ${INSTALL_HINT} Or install the browser package so the agent can do it.`;
}

/** The viewport for a name or a width; the default one when none is asked for. */
export function pickViewport(config: Configuration, wanted: string | number | undefined): Viewport {
  if (wanted === undefined) {
    const found = config.viewports.find((item) => item.name === config.defaultViewport);
    if (found) return found;
    throw new Refusal(`defaultViewport ${config.defaultViewport} is not in viewports.`);
  }
  const found =
    typeof wanted === "number"
      ? config.viewports.find((item) => item.width === wanted)
      : config.viewports.find((item) => item.name === wanted);
  if (found) return found;
  if (typeof wanted === "number")
    return { name: `${wanted}px`, width: wanted, height: config.defaultHeight };
  throw new Refusal(
    `No viewport named ${wanted}. Viewports: ${config.viewports.map((v) => v.name).join(", ")}.`,
  );
}

/** The tool's arguments checked against what its schema allows. */
export function toolArguments(input: PluginHostJson): {
  path: string | undefined;
  width: number | undefined;
} {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => key !== "path" && key !== "width"))
    throw new Refusal("Invalid input");
  const { path, width } = input as { path?: unknown; width?: unknown };
  if (path !== undefined && !isPagePath(path))
    throw new Refusal("path must start with one / and have no spaces or ..");
  if (
    width !== undefined &&
    (typeof width !== "number" || !Number.isSafeInteger(width) || width < 200 || width > 3840)
  )
    throw new Refusal("width must be a whole number from 200 to 3840");
  return { path, width };
}

export const USAGE =
  "Use /preview [start | stop | restart | shot [viewport or width] [/page] | shots [/page]]";

/** A picture the agent must take itself, with the browser package's tools. */
export interface Handoff {
  readonly kind: "browser";
  readonly url: string;
  readonly text: string;
}
export interface Session {
  notice: string;
  page: string | undefined;
}
export interface Budget {
  readonly remainingMs: number;
  readonly signal: AbortSignal;
}

export interface ToolExtra {
  url?: string;
  width?: number;
  height?: number;
  paths?: string[];
}

/** The tool's output: every field present, the status first. */
export function toolResult(server: DevServer, status: string, text: string, extra: ToolExtra) {
  return {
    status,
    text: text.slice(0, 900),
    url: extra.url ?? server.url ?? "",
    width: extra.width ?? 0,
    height: extra.height ?? 0,
    paths: extra.paths ?? [],
    server: server.phase,
  };
}

/** What the model is told about a picture it cannot view. */
export function capturedText(shot: Shot, config: Configuration): string {
  const big = shot.kilobytes > config.attachMaxKilobytes;
  return `Captured ${shot.url} at ${shot.width}x${shot.height} and saved it to ${shot.path}. You cannot view it: the person sees it in the /preview panel${big ? ", but it is too large to attach" : " and can attach it to a message"}.`;
}
