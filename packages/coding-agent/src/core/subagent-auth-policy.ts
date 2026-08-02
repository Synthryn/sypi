/** Credential validity and model-offer policy for package subagent surfaces. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";
import type { SubagentAuthMap } from "./subagent-facade.ts";

function credentialValid(value: unknown, now: number): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Readonly<Record<string, unknown>>;
  if (record["type"] === "api_key") return typeof record["key"] === "string" && record["key"] !== "";
  if (record["type"] !== "oauth" || typeof record["access"] !== "string" || record["access"] === "") return false;
  return typeof record["expires"] !== "number" || record["expires"] > now || (typeof record["refresh"] === "string" && record["refresh"] !== "");
}

/** Read the product credential map without exposing a host core import. */
export function readSubagentAuthMap(path = join(getAgentDir(), "auth.json")): SubagentAuthMap {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as SubagentAuthMap)
      : {};
  } catch {
    return {};
  }
}

/** OpenAI API credentials may be satisfied by the separate Codex login. */
export function subagentProviderAuthed(provider: string, auth: SubagentAuthMap, now: number): boolean {
  const keys = provider === "openai" ? ["openai", "openai-codex"] : [provider];
  return keys.some((key) => credentialValid(auth[key], now));
}

/** Restrict roster model offers to currently authenticated providers. */
export function gateSubagentOfferedModels<T extends { readonly provider: string }>(models: readonly T[], auth: SubagentAuthMap, now: number): T[] {
  return models.filter((model) => subagentProviderAuthed(model.provider, auth, now));
}
