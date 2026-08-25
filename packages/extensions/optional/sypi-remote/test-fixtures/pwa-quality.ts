import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));

export const pwaSource = {
  application: readFileSync(new URL("../web/app.js", import.meta.url), "utf8"),
  extensions: readFileSync(new URL("../web/extensions.js", import.meta.url), "utf8"),
  extensionStyles: readFileSync(new URL("../web/extensions.css", import.meta.url), "utf8"),
  document: readFileSync(new URL("../web/index.html", import.meta.url), "utf8"),
  styles: readFileSync(new URL("../web/app.css", import.meta.url), "utf8"),
  packageDir: PACKAGE_DIR,
} as const;

export const viewportProfiles = [
  { name: "desktop", width: 1440, height: 960 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "iphone", width: 390, height: 844 },
  { name: "android", width: 360, height: 800 },
] as const;

export const qualityBudgets = {
  diffLines: 400,
  frameWorkMs: 16.7,
  transcriptRetainedEntries: 320,
  transcriptNodes: 160,
  updateWorkMs: 8,
} as const;

export interface CapabilityMarkup {
  readonly capabilities: Readonly<Record<string, boolean>>;
  readonly rendered: readonly string[];
}

export function enabledCapabilitiesOnly({ capabilities, rendered }: CapabilityMarkup): boolean {
  return rendered.every((capability) => capabilities[capability]);
}

export function boundedWindow<T>(entries: readonly T[], limit: number): readonly T[] {
  return entries.slice(Math.max(0, entries.length - limit));
}

export function isBoundedBy(entries: { readonly length: number }, limit: number): boolean {
  return entries.length <= limit;
}

export function sourceContains(source: string, fragments: readonly string[]): boolean {
  return fragments.every((fragment) => source.includes(fragment));
}

export function sourceOrder(source: string, fragments: readonly string[]): boolean {
  let offset = 0;
  for (const fragment of fragments) {
    const index = source.indexOf(fragment, offset);
    if (index < 0) return false;
    offset = index + fragment.length;
  }
  return true;
}
