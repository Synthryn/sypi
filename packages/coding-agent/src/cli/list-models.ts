/**
 * List available models with optional fuzzy search
 */

import type { Api, Model } from "@synthryn/sypi-ai";
import { fuzzyFilter } from "@synthryn/sypi-tui";
import chalk from "chalk";
import { formatNoModelsAvailableMessage } from "../core/auth-guidance.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";

/**
 * Format a number as human-readable (e.g., 200000 -> "200K", 1000000 -> "1M")
 */
function formatTokenCount(count: number): string {
  if (count >= 1_000_000) {
    const millions = count / 1_000_000;
    return millions % 1 === 0 ? `${millions}M` : `${millions.toFixed(1)}M`;
  }
  if (count >= 1_000) {
    const thousands = count / 1_000;
    return thousands % 1 === 0 ? `${thousands}K` : `${thousands.toFixed(1)}K`;
  }
  return count.toString();
}

/**
 * List available models, optionally filtered by search pattern
 */
export interface ListModelsOptions {
  provider?: string;
  searchPattern?: string;
  output?: "text" | "json";
}

type ModelJson = {
  provider: string;
  id: string;
  name: string;
  api: string;
  reasoning: boolean;
  input: readonly ("text" | "image")[];
  contextWindow: number;
  maxTokens: number;
};

function stableCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function toModelJson(model: Model<Api>): ModelJson {
  return {
    provider: model.provider,
    id: model.id,
    name: model.name,
    api: model.api,
    reasoning: model.reasoning,
    input: [...model.input],
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  };
}

/** List available models with optional provider/search filtering and stable JSON output. */
export async function listModels(
  modelRuntime: ModelRuntime,
  options: ListModelsOptions = {},
): Promise<void> {
  const { provider, searchPattern, output = "text" } = options;
  const loadError = modelRuntime.getError();
  if (loadError) {
    process.stderr.write(`${chalk.yellow(`Warning: errors loading models.json:\n${loadError}`)}\n`);
  }

  const models = [...(await modelRuntime.getAvailable(provider))];

  if (models.length === 0) {
    if (output === "json") {
      process.stdout.write(`${JSON.stringify({ schemaVersion: 1, models: [] })}\n`);
      return;
    }
    process.stdout.write(`${formatNoModelsAvailableMessage()}\n`);
    return;
  }

  // Apply fuzzy filter if search pattern provided
  let filteredModels: Model<Api>[] = models;
  if (searchPattern) {
    filteredModels = fuzzyFilter(models, searchPattern, (m) => `${m.provider} ${m.id}`);
  }

  if (filteredModels.length === 0) {
    if (output === "json") {
      process.stdout.write(`${JSON.stringify({ schemaVersion: 1, models: [] })}\n`);
      return;
    }
    process.stdout.write(`No models matching "${searchPattern}"\n`);
    return;
  }

  // Sort by provider, then by model id
  filteredModels.sort((a, b) => {
    const providerCmp = stableCompare(a.provider, b.provider);
    if (providerCmp !== 0) return providerCmp;
    return stableCompare(a.id, b.id);
  });

  if (output === "json") {
    process.stdout.write(
      `${JSON.stringify({ schemaVersion: 1, models: filteredModels.map(toModelJson) })}\n`,
    );
    return;
  }

  // Calculate column widths
  const rows = filteredModels.map((m) => ({
    provider: m.provider,
    model: m.id,
    context: formatTokenCount(m.contextWindow),
    maxOut: formatTokenCount(m.maxTokens),
    thinking: m.reasoning ? "yes" : "no",
    images: m.input.includes("image") ? "yes" : "no",
  }));

  const headers = {
    provider: "provider",
    model: "model",
    context: "context",
    maxOut: "max-out",
    thinking: "thinking",
    images: "images",
  };

  const widths = {
    provider: Math.max(headers.provider.length, ...rows.map((r) => r.provider.length)),
    model: Math.max(headers.model.length, ...rows.map((r) => r.model.length)),
    context: Math.max(headers.context.length, ...rows.map((r) => r.context.length)),
    maxOut: Math.max(headers.maxOut.length, ...rows.map((r) => r.maxOut.length)),
    thinking: Math.max(headers.thinking.length, ...rows.map((r) => r.thinking.length)),
    images: Math.max(headers.images.length, ...rows.map((r) => r.images.length)),
  };

  // Print header
  const headerLine = [
    headers.provider.padEnd(widths.provider),
    headers.model.padEnd(widths.model),
    headers.context.padEnd(widths.context),
    headers.maxOut.padEnd(widths.maxOut),
    headers.thinking.padEnd(widths.thinking),
    headers.images.padEnd(widths.images),
  ].join("  ");
  process.stdout.write(`${headerLine}\n`);

  // Print rows
  for (const row of rows) {
    const line = [
      row.provider.padEnd(widths.provider),
      row.model.padEnd(widths.model),
      row.context.padEnd(widths.context),
      row.maxOut.padEnd(widths.maxOut),
      row.thinking.padEnd(widths.thinking),
      row.images.padEnd(widths.images),
    ].join("  ");
    process.stdout.write(`${line}\n`);
  }
}
