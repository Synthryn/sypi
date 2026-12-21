import type { ProviderLimits } from "../../../protocol/src/provider-limits.ts";
import type { CredentialBinding } from "../providers/_shared/credentials.ts";
import { enterpriseDomain } from "../providers/github-copilot-enterprise/index.ts";
import { copilotUsageRequest, parseCopilotUsage } from "../providers/github-copilot/usage.ts";
import { kimiCodeProvider } from "../providers/kimi-code/index.ts";
import { kimiCodeGlobalProvider } from "../providers/kimi-code-global/index.ts";
import { kimiUsageRequest, parseKimiUsage } from "../providers/kimi-code/usage.ts";
import { minimaxUsageRequest, parseMinimaxUsage } from "../providers/minimax/usage.ts";
import { parseZaiUsage, zaiUsageRequest } from "../providers/zai/usage.ts";

type Parse = (
  json: unknown,
  context: { provider: string; accountId: string; now: number; warnAt?: number },
) => ProviderLimits | undefined;

/** A subscription plan's own usage document: how to ask for it and how to read it. */
export interface PlanUsage {
  request(
    token: string,
    binding: CredentialBinding,
  ): { url: string; headers: Record<string, string> };
  parse: Parse;
}

const copilot = (enterprise: boolean): PlanUsage => ({
  request: (token, binding) =>
    copilotUsageRequest(token, enterprise ? enterpriseDomain(binding) : undefined),
  parse: parseCopilotUsage,
});
const kimi = (endpoint: string): PlanUsage => ({
  request: (token, { accountId }) => kimiUsageRequest(endpoint, token, accountId),
  parse: parseKimiUsage,
});
const minimax = (china: boolean): PlanUsage => ({
  request: (token) => minimaxUsageRequest(token, china),
  parse: parseMinimaxUsage,
});

const PLAN_USAGE: Readonly<Record<string, PlanUsage>> = {
  "github-copilot": copilot(false),
  "github-copilot-enterprise": copilot(true),
  "kimi-code": kimi(kimiCodeProvider.endpoint),
  "kimi-code-global": kimi(kimiCodeGlobalProvider.endpoint),
  "zai-anthropic": { request: zaiUsageRequest, parse: parseZaiUsage },
  minimax: minimax(false),
  "minimax-code": minimax(false),
  "minimax-cn": minimax(true),
  "minimax-code-cn": minimax(true),
};

export function planUsage(provider: string): PlanUsage | undefined {
  return PLAN_USAGE[provider];
}
