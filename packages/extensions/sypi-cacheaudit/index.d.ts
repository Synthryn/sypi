import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";

export type Severity = "high" | "medium" | "advisory";
export interface Finding {
  kind: string;
  severity: Severity;
  snippet: string;
  region: { kind: string; label: string };
  recommendation: string;
}
export interface AuditReport {
  findings: Finding[];
  scanned: { systemPromptChars: number; toolCount: number; prefixMessageCount: number };
}
export function scanText(
  text: string,
): Array<{ kind: string; severity: Severity; snippet: string; index: number; why: string }>;
export function isCanonicalOrder(names: readonly string[]): boolean;
export function canonicalizeJson(value: unknown): unknown;
export function isCanonicalJson(value: unknown): boolean;
export function auditPrefix(input: {
  systemPrompt: string;
  tools: Array<{
    name: string;
    description: string;
    guidelines: readonly string[];
    parameters: unknown;
  }>;
  prefixMessages: Array<{ role: string; text: string }>;
}): AuditReport;
export function isClean(report: AuditReport): boolean;
export function hasHighPrefixVolatility(report: AuditReport): boolean;
export function renderReport(report: AuditReport): string;
export function passiveNotice(report: AuditReport): string | undefined;
export function readCacheauditConfig(ctx: { readScopedSettings(name: string): unknown }): {
  auto: boolean;
};
export function createCacheauditExtension(
  pi: ExtensionAPI,
  options?: { readConfig?(ctx: { readScopedSettings(name: string): unknown }): { auto: boolean } },
): void;
export default function cacheaudit(pi: ExtensionAPI): void;
