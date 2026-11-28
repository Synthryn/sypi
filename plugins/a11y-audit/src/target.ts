import { realpathSync, statSync } from "node:fs";
import { extname, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Configuration } from "./config.ts";
import { Refusal } from "./engine.ts";

export interface Target {
  /** What the person typed or the tool was given, as the panel shows it. */
  readonly label: string;
  /** What the browser opens. */
  readonly url: string;
}

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/u;
const HTML = new Set([".html", ".htm", ".xhtml"]);

export const isLoopback = (hostname: string) =>
  LOOPBACK.test(hostname.toLowerCase()) || hostname.toLowerCase().endsWith(".localhost");

/** Whether an address may be audited: http(s) on loopback, or anywhere when allowRemote is on. */
export function allowedAddress(address: string, config: Configuration): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    (config.allowRemote || isLoopback(url.hostname))
  );
}

function webTarget(text: string, config: Configuration): Target {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Refusal(`That is not an address: ${text.slice(0, 120)}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Refusal("Only http and https addresses, or an html file in the workspace.");
  if (!allowedAddress(text, config))
    throw new Refusal(
      `${url.hostname} is not a loopback address. Turn on the allowRemote setting to audit other sites.`,
    );
  return { label: url.href, url: url.href };
}

function fileTarget(workspace: string, path: string, config: Configuration): Target {
  if (path.includes("\0")) throw new Refusal("That is not a file path.");
  let root: string;
  let real: string;
  try {
    root = realpathSync(workspace);
    real = realpathSync(resolve(root, path));
  } catch {
    throw new Refusal(`No file ${path.slice(0, 200)} in the workspace.`);
  }
  const inside = relative(root, real);
  if (inside === "" || inside.startsWith("..") || inside.startsWith(sep))
    throw new Refusal("The file must be inside the workspace.");
  const info = statSync(real);
  if (!info.isFile() || !HTML.has(extname(real).toLowerCase()))
    throw new Refusal("The path must name an .html file.");
  if (info.size > config.maxFileKilobytes * 1024)
    throw new Refusal(`The file is over ${config.maxFileKilobytes} KB (maxFileKilobytes setting).`);
  return { label: inside, url: pathToFileURL(real).href };
}

/** The page to audit: an address, a workspace file, or (with neither) the defaultUrl setting. */
export function pickTarget(
  workspace: string,
  config: Configuration,
  given: { url?: string | undefined; path?: string | undefined },
): Target {
  if (given.url !== undefined && given.path !== undefined)
    throw new Refusal("Give a url or a path, not both.");
  if (given.path !== undefined) return fileTarget(workspace, given.path, config);
  return webTarget(given.url ?? config.defaultUrl, config);
}

/** What `/a11y` was given: an address with or without its scheme, or a file path. */
export function parseTyped(text: string): { url?: string; path?: string } {
  const typed = text.trim();
  if (typed === "") return {};
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(typed)) return { url: typed };
  if (/^(localhost|127(\.\d{1,3}){3}|\[::1\])(:\d+)?(\/|$)/iu.test(typed))
    return { url: `http://${typed}` };
  return { path: typed };
}
