import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { DEFAULT_SLOP_CONFIG, type SlopConfig } from "./config.ts";
import { detectRepoFrontend, frontendGateOpen } from "./frontend.ts";
import { type RuleDiagnostic, loadRules } from "./rules.ts";
import {
  createScanner,
  looksGenerated,
  requiresAgentJudgment,
  shouldSkipPath,
  type DetectionConfidence,
  type HitSample,
} from "./scan.ts";

export interface SlopDeps {
  listFiles(cwd: string, diff: boolean, config: SlopConfig): Promise<string[]>;
  listDir(cwd: string, dir: string, config: SlopConfig): Promise<string[]>;
  readFile(path: string): string | undefined;
  isDirectory(path: string): boolean;
  realpath?(path: string): string;
  fileSize?(path: string): number | undefined;
}

export interface ScanParams {
  op: "scan";
  paths?: string[];
  diff?: boolean;
  judgment?: boolean;
  maxFileChars?: number;
  maxTotalChars?: number;
}

export interface FlaggedItem {
  file: string;
  line: number;
  col: number;
  ruleId: string;
  ruleName: string;
  category: string;
  snippet: string;
  confidence: DetectionConfidence;
  occurrences: number;
  evidence: string;
  samples: readonly HitSample[];
}

export interface RuleFix {
  id: string;
  name: string;
  fix: string;
}

export interface AgentGuidance {
  id: string;
  name: string;
  category: string;
  detect: string;
  fix: string;
}

export interface ScanReport {
  scanned: number;
  scannedChars: number;
  skippedLarge: number;
  skippedBudget: number;
  maxFileChars: number;
  maxTotalChars: number;
  flagged: FlaggedItem[];
  rules: RuleFix[];
  agentGuidance: AgentGuidance[];
  diagnostics: RuleDiagnostic[];
}

const DEFAULT_MAX_FILE_CHARS = 500_000;
const DEFAULT_MAX_TOTAL_CHARS = 25_000_000;
const DEFAULT_MAX_FILE_BYTES = 2_000_000;

function containedPath(cwd: string, file: string, deps: SlopDeps): string | undefined {
  try {
    const root = deps.realpath?.(cwd) ?? realpathSync(cwd);
    const canonical = deps.realpath?.(file) ?? realpathSync(file);
    const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
    return canonical === root || canonical.startsWith(rootPrefix) ? canonical : undefined;
  } catch {
    return undefined;
  }
}

async function expandDirectory(
  deps: SlopDeps,
  cwd: string,
  dir: string,
  config: SlopConfig,
): Promise<string[]> {
  const files = await deps.listDir(cwd, dir, config);
  return files.slice(0, config.maxDirExpansionFiles);
}

async function resolveFiles(
  deps: SlopDeps,
  cwd: string,
  params: ScanParams,
  config: SlopConfig,
): Promise<string[]> {
  if (params.paths !== undefined && params.paths.length > 0) {
    const files: string[] = [];
    for (const path of params.paths) {
      const absolute = isAbsolute(path) ? path : join(cwd, path);
      if (deps.isDirectory(absolute)) {
        files.push(...(await expandDirectory(deps, cwd, absolute, config)));
      } else {
        files.push(absolute);
      }
    }
    return files;
  }
  return deps.listFiles(cwd, params.diff === true, config);
}

function typescriptSibling(path: string): string | undefined {
  if (path.endsWith(".jsx")) return `${path.slice(0, -4)}.tsx`;
  if (path.endsWith(".mjs")) return `${path.slice(0, -4)}.mts`;
  if (path.endsWith(".cjs")) return `${path.slice(0, -4)}.cts`;
  if (path.endsWith(".js")) return `${path.slice(0, -3)}.ts`;
  return undefined;
}

function preferEditableSources(files: readonly string[]): string[] {
  const unique = new Set(files);
  return [...unique].filter((file) => {
    const sibling = typescriptSibling(file);
    if (sibling === undefined) return true;
    if (unique.has(sibling)) return false;
    const sourceSibling = sibling.replace(/([\\/])runtime([\\/])/u, "$1src$2");
    return !unique.has(sourceSibling);
  });
}

function reportPath(cwd: string, file: string): string {
  const path = relative(cwd, file);
  if (path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
    return path.replace(/\\/g, "/");
  }
  return file;
}

export async function runScan(
  deps: SlopDeps,
  cwd: string,
  params: ScanParams,
  projectTrusted = false,
  config: SlopConfig = DEFAULT_SLOP_CONFIG,
): Promise<ScanReport> {
  const loaded = loadRules(cwd, projectTrusted);
  const active = loaded.rules.filter((rule) => rule.enabled !== false);
  const byId = new Map(active.map((rule) => [rule.id, rule]));
  const scanner = createScanner(active);
  const repoFrontend = detectRepoFrontend(cwd);
  const files = preferEditableSources(await resolveFiles(deps, cwd, params, config));
  const flagged: FlaggedItem[] = [];
  let scannedFrontend = false;
  let scanned = 0;
  let scannedChars = 0;
  let skippedLarge = 0;
  let skippedBudget = 0;
  const maxFileChars = params.maxFileChars ?? DEFAULT_MAX_FILE_CHARS;
  const maxTotalChars = params.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS;

  for (const file of new Set(files)) {
    const canonical =
      deps.realpath === undefined ? resolve(file) : containedPath(cwd, resolve(file), deps);
    if (canonical === undefined || shouldSkipPath(canonical)) continue;
    const size =
      deps.fileSize?.(canonical) ??
      (() => {
        try {
          return statSync(canonical).size;
        } catch {
          return undefined;
        }
      })();
    if (size !== undefined && size > DEFAULT_MAX_FILE_BYTES) {
      skippedLarge++;
      continue;
    }
    const text = deps.readFile(canonical);
    if (text === undefined || looksGenerated(text)) continue;
    if (text.length > maxFileChars) {
      skippedLarge++;
      continue;
    }
    if (scannedChars + text.length > maxTotalChars) {
      skippedBudget++;
      continue;
    }
    scanned++;
    scannedChars += text.length;
    const gateOpen = frontendGateOpen(canonical, repoFrontend, text);
    if (gateOpen) scannedFrontend = true;
    for (const hit of scanner.scanFile(canonical, text, { frontend: gateOpen, prechecked: true })) {
      const rule = byId.get(hit.ruleId);
      flagged.push({
        file: reportPath(cwd, canonical),
        line: hit.line,
        col: hit.col,
        ruleId: hit.ruleId,
        ruleName: rule?.name ?? hit.ruleId,
        category: rule?.category ?? "other",
        snippet: hit.snippet,
        confidence: hit.confidence,
        occurrences: hit.occurrences,
        evidence: hit.evidence,
        samples: hit.samples,
      });
    }
  }

  flagged.sort((left, right) => {
    const confidence =
      left.confidence === right.confidence ? 0 : left.confidence === "high" ? -1 : 1;
    return confidence || left.file.localeCompare(right.file) || left.line - right.line;
  });

  const flaggedRuleIds = new Set(flagged.map((item) => item.ruleId));
  const rules: RuleFix[] = [...flaggedRuleIds].map((id) => {
    const rule = byId.get(id);
    return { id, name: rule?.name ?? id, fix: rule?.fix ?? "" };
  });
  const agentGuidance: AgentGuidance[] =
    params.judgment === true
      ? active
          .filter(
            (rule) =>
              requiresAgentJudgment(rule) &&
              rule.category !== "commit" &&
              (rule.scope === "any" || scannedFrontend),
          )
          .map((rule) => ({
            id: rule.id,
            name: rule.name,
            category: rule.category,
            detect: rule.detect,
            fix: rule.fix,
          }))
      : [];

  return {
    scanned,
    scannedChars,
    skippedLarge,
    skippedBudget,
    maxFileChars,
    maxTotalChars,
    flagged,
    rules,
    agentGuidance,
    diagnostics: loaded.diagnostics,
  };
}
