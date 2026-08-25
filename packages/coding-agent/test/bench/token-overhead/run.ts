/**
 * Token-overhead benchmark entry point.
 *
 * Usage:
 *   npx tsx packages/coding-agent/test/bench/token-overhead/run.ts [options]
 *
 * Options:
 *   --live        run live validation against api.deepseek.com (spends money)
 *   --budget <n>  hard spend ceiling in USD (default 10, only enforced with --live)
 *   --cwd <path>  working directory whose context files are measured (default: repo root)
 *   --model <id>  model id used for the deepseek preset rule and tokenizer family
 *   --task <text> user task used for the live requests
 *   --out <dir>   report output directory (default: results/<iso-timestamp>)
 *   --pi-dir <path> path to the upstream pi checkout (default: ../../../sypi-refs/pi)
 *
 * Never prints, logs, or persists the API key.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assemble, countTokens, type WireTool } from "./assemble.ts";
import { BudgetTracker, resolveDeepseekKey, runLivePair, type LiveCallRecord } from "./live.ts";
import { getAgentDir } from "../../../src/config.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..", "..", "..", "..");
const DEFAULT_PI_DIR = resolve(REPO_ROOT, "..", "sypi-refs", "pi");

type LiveRecord = LiveCallRecord & { readonly localEstimate: number };

interface LiveSnapshot {
  readonly label: string;
  readonly systemMessage: string;
  readonly wireTools: readonly WireTool[];
  readonly localEstimate: number;
}

interface CliOptions {
  readonly live: boolean;
  readonly budgetUsd: number;
  readonly cwd: string;
  readonly model: string;
  readonly task: string;
  readonly outDir: string;
  readonly piDir: string;
}

function parseArgs(argv: readonly string[]): CliOptions {
  let live = false;
  let budgetUsd = 10;
  let cwd = REPO_ROOT;
  let model = "deepseek-v4-flash";
  let task = "List the files in this project and summarize its layout in a few lines.";
  let outDir: string | undefined;
  let piDir = process.env["SYPI_REFS_DIR"] ?? DEFAULT_PI_DIR;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--live") {
      live = true;
    } else if (arg === "--budget") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--budget requires a number");
      budgetUsd = Number(value);
      index++;
    } else if (arg === "--cwd") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--cwd requires a path");
      cwd = resolve(value);
      index++;
    } else if (arg === "--model") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--model requires an id");
      model = value;
      index++;
    } else if (arg === "--task") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--task requires text");
      task = value;
      index++;
    } else if (arg === "--out") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--out requires a directory");
      outDir = resolve(value);
      index++;
    } else if (arg === "--pi-dir") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--pi-dir requires a path");
      piDir = resolve(value);
      index++;
    }
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return {
    live,
    budgetUsd,
    cwd,
    model,
    task,
    outDir: outDir ?? join(HERE, "results", timestamp),
    piDir,
  };
}

function formatUsd(value: number): string {
  return `$${value.toFixed(6)}`;
}

function countRow(
  label: string,
  count: { readonly tokens: number; readonly chars: number; readonly bytes: number },
): string {
  return `| ${label} | ${count.tokens} | ${count.chars} | ${count.bytes} |`;
}

function writeReport(options: CliOptions): {
  readonly metricsPath: string;
  readonly reportPath: string;
} {
  const metricsPath = join(options.outDir, "metrics.json");
  const reportPath = join(options.outDir, "report.md");
  return { metricsPath, reportPath };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const agentDir = getAgentDir();

  process.stdout.write(`token-overhead benchmark\n`);
  process.stdout.write(`  cwd:       ${options.cwd}\n`);
  process.stdout.write(`  model:     ${options.model}\n`);
  process.stdout.write(`  pi dir:    ${options.piDir}\n`);
  process.stdout.write(`  live:      ${options.live ? "yes" : "no"}\n`);
  if (options.live) process.stdout.write(`  budget:    ${formatUsd(options.budgetUsd)}\n`);

  const result = await assemble(
    { cwd: options.cwd, agentDir, model: options.model },
    options.piDir,
  );

  const liveRecords: LiveRecord[] = [];
  let cacheHitFractions: ReadonlyArray<{ readonly label: string; readonly fraction: number }> = [];
  const budget = new BudgetTracker(options.budgetUsd);

  if (options.live) {
    const apiKey = resolveDeepseekKey();
    if (apiKey === undefined) {
      throw new Error(
        "no deepseek api key found: set DEEPSEEK_API_KEY or provide a key under deepseek.key in ~/.local/share/opencode/auth.json",
      );
    }
    // DeepSeek rejects the builtin edit schema (TypeBox union without a
    // top-level "type": "object"); see the findings section of the report.
    // Live token counts are measured with the offending tool omitted.
    const droppedTools = new Set(["edit"]);
    const liveSnapshots: LiveSnapshot[] = [result.sypi, result.pi].map((snapshot) => {
      const wireTools = snapshot.wireTools.filter((tool) => !droppedTools.has(tool.function.name));
      const localEstimate =
        countTokens(snapshot.systemMessage).tokens + countTokens(JSON.stringify(wireTools)).tokens;
      return { ...snapshot, wireTools, localEstimate };
    });
    for (const snapshot of liveSnapshots) {
      const pair = await runLivePair({
        label: snapshot.label,
        apiKey,
        model: options.model,
        system: snapshot.systemMessage,
        wireTools: snapshot.wireTools,
        task: options.task,
      });
      liveRecords.push(
        ...pair.records.map((record) => ({ ...record, localEstimate: snapshot.localEstimate })),
      );
      cacheHitFractions = [
        ...cacheHitFractions,
        { label: snapshot.label, fraction: pair.cacheHitFraction },
      ];
      const pairCost = pair.records.reduce((sum, record) => sum + record.costUsd, 0);
      if (!budget.spend(pairCost)) {
        process.stdout.write(
          `spend ceiling reached (${formatUsd(budget.limitUsd)}); stopping live runs\n`,
        );
        break;
      }
    }
  }

  mkdirSync(options.outDir, { recursive: true });
  const { metricsPath, reportPath } = writeReport(options);

  const metrics = {
    generatedAt: new Date().toISOString(),
    model: result.model,
    cwd: options.cwd,
    switches: result.switches,
    contextFiles: result.contextFiles,
    skillCount: result.skillCount,
    extensionCount: result.extensionCount,
    activeToolCount: result.activeToolCount,
    sypi: {
      systemTokens: result.sypi.counts.system.tokens,
      toolsBlockTokens: result.sypi.counts.toolsBlock.tokens,
      prefixTokens: result.sypi.counts.prefix.tokens,
    },
    pi: {
      systemTokens: result.pi.counts.system.tokens,
      toolsBlockTokens: result.pi.counts.toolsBlock.tokens,
      prefixTokens: result.pi.counts.prefix.tokens,
    },
    deltaSypiOverPiTokens: result.deltaSypiOverPi.tokens,
    decomposition: {
      standingRulesTokens: result.decomposition.standingRules.tokens,
      guidelineRulesTokens: result.decomposition.guidelineRules.tokens,
      terseStyleTokens: result.decomposition.terseStyle.tokens,
      minimalStyleTokens: result.decomposition.minimalStyle.tokens,
      packagePolicyTotalTokens: result.decomposition.packagePolicyTotal.tokens,
      packagePolicyBudget: result.decomposition.packagePolicyBudget,
      contextFilesTokens: result.decomposition.contextFiles.tokens,
      skillsTokens: result.decomposition.skills.tokens,
      toolSnippetsTokens: result.decomposition.toolSnippets.tokens,
    },
    perTool: result.decomposition.perTool.map((tool) => ({
      name: tool.name,
      source: tool.source,
      tokens: tool.count.tokens,
    })),
    extensionToolsByPackage: result.decomposition.extensionToolsByPackage.map((entry) => ({
      packageName: entry.packageName,
      tokens: entry.count.tokens,
    })),
    live: liveRecords.map((record) => ({
      label: record.label,
      round: record.round,
      ok: record.ok,
      ...(record.error === undefined ? {} : { error: record.error }),
      usedStrictFallback: record.usedStrictFallback,
      localEstimate: record.localEstimate,
      ...(record.usage === undefined
        ? {}
        : {
            promptTokens: record.usage.promptTokens,
            cachedTokens: record.usage.cachedTokens,
            outputTokens: record.usage.outputTokens,
          }),
      costUsd: record.costUsd,
    })),
    cacheHitFractions,
    totalLiveSpendUsd: liveRecords.reduce((sum, record) => sum + record.costUsd, 0),
  };
  writeFileSync(metricsPath, `${JSON.stringify(metrics, null, 2)}\n`);

  const lines: string[] = [];
  lines.push(`# Token-overhead benchmark — ${new Date().toISOString()}`);
  lines.push("");
  lines.push(`- model: ${result.model}`);
  lines.push(`- cwd: ${options.cwd}`);
  lines.push(`- prompt switches: ${JSON.stringify(result.switches)}`);
  lines.push(
    `- context files: ${result.contextFiles.length} (${result.contextFiles.map((path) => basenameOnly(path)).join(", ") || "none"})`,
  );
  lines.push(
    `- skills loaded: ${result.skillCount}, extensions loaded: ${result.extensionCount}, active tools: ${result.activeToolCount}`,
  );
  lines.push("");
  lines.push("## Assembled prefix (local tokenizer estimate, cl100k proxy for deepseek)");
  lines.push("");
  lines.push("| snapshot | system | tools block | prefix total |");
  lines.push("| --- | ---: | ---: | ---: |");
  lines.push(
    `| sypi | ${result.sypi.counts.system.tokens} | ${result.sypi.counts.toolsBlock.tokens} | ${result.sypi.counts.prefix.tokens} |`,
  );
  lines.push(
    `| pi (baseline) | ${result.pi.counts.system.tokens} | ${result.pi.counts.toolsBlock.tokens} | ${result.pi.counts.prefix.tokens} |`,
  );
  lines.push(
    `| sypi minus pi | ${result.sypi.counts.system.tokens - result.pi.counts.system.tokens} | ${result.sypi.counts.toolsBlock.tokens - result.pi.counts.toolsBlock.tokens} | ${result.deltaSypiOverPi.tokens} |`,
  );
  lines.push("");
  lines.push("### Component counts (tokens / chars / bytes)");
  lines.push("");
  lines.push("| component | tokens | chars | bytes |");
  lines.push("| --- | ---: | ---: | ---: |");
  lines.push(countRow("sypi system message", result.sypi.counts.system));
  lines.push(countRow("sypi tools block", result.sypi.counts.toolsBlock));
  lines.push(countRow("pi system message", result.pi.counts.system));
  lines.push(countRow("pi tools block", result.pi.counts.toolsBlock));
  lines.push(countRow("standing rules (5) + model preset", result.decomposition.standingRules));
  lines.push(countRow("guideline rules (2)", result.decomposition.guidelineRules));
  lines.push(countRow("direct output style block", result.decomposition.terseStyle));
  lines.push(countRow("minimum correct change block", result.decomposition.minimalStyle));
  lines.push(countRow("package policy total", result.decomposition.packagePolicyTotal));
  lines.push(countRow("project context files", result.decomposition.contextFiles));
  lines.push(countRow("skills section", result.decomposition.skills));
  lines.push(countRow("tool snippets in system message", result.decomposition.toolSnippets));
  lines.push("");
  lines.push(
    `Package-owned policy budget: ${result.decomposition.packagePolicyBudget} tokens (SESSION_PROMPT_PREFIX_TOKEN_BUDGET); actual: ${result.decomposition.packagePolicyTotal.tokens} tokens.`,
  );
  lines.push("");
  lines.push("### Per-tool wire cost (tokens)");
  lines.push("");
  lines.push("| tool | source | tokens |");
  lines.push("| --- | --- | ---: |");
  for (const tool of result.decomposition.perTool) {
    lines.push(`| ${tool.name} | ${tool.source} | ${tool.count.tokens} |`);
  }
  lines.push("");
  lines.push("### Extension tool cost by package (tokens)");
  lines.push("");
  lines.push("| package | tokens |");
  lines.push("| --- | ---: |");
  for (const entry of result.decomposition.extensionToolsByPackage) {
    lines.push(`| ${entry.packageName} | ${entry.count.tokens} |`);
  }
  lines.push("");

  if (liveRecords.length > 0) {
    lines.push("## Live validation (api.deepseek.com, real usage)");
    lines.push("");
    lines.push("Round 1 is cache-busted (a marker appended to the system message) so the cold");
    lines.push("price is measured even when the server-side prefix cache from an earlier run");
    lines.push("still holds; round 2 is the exact product payload and shows the warm-cache");
    lines.push("steady state. The builtin `edit` tool is dropped from live payloads: DeepSeek");
    lines.push("rejects its TypeBox union schema (findings below). Local estimate column counts");
    lines.push("the exact payload sent, so the tokenizer calibration ratio is apples-to-apples.");
    lines.push("");
    lines.push("| label | round | ok | prompt | cached | output | local est. | cost |");
    lines.push("| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |");
    for (const record of liveRecords) {
      const usage = record.usage;
      lines.push(
        `| ${record.label} | ${record.round} | ${record.ok ? "yes" : `no (${record.error ?? "error"})`} | ${usage?.promptTokens ?? "-"} | ${usage?.cachedTokens ?? "-"} | ${usage?.outputTokens ?? "-"} | ${record.localEstimate} | ${formatUsd(record.costUsd)} |`,
      );
    }
    lines.push("");
    for (const hit of cacheHitFractions) {
      lines.push(`- ${hit.label} warm-cache hit fraction: ${(hit.fraction * 100).toFixed(1)}%`);
    }
    lines.push("");
    lines.push(
      `Total live spend: ${formatUsd(metrics.totalLiveSpendUsd)} (ceiling ${formatUsd(budget.limitUsd)}).`,
    );
    lines.push("");
    lines.push("## Findings");
    lines.push("");
    lines.push("- **DeepSeek rejects the builtin `edit` tool schema.** The product serializes the");
    lines.push(
      '  TypeBox union schema as `{"anyOf": [...]}` with no top-level `type`. DeepSeek\'s',
    );
    lines.push(
      '  validator demands `type: "object"` and answers 400 (`Invalid schema for function`);',
    );
    lines.push('  adding `"type": "object"` to the same schema passes. A live session on');
    lines.push("  api.deepseek.com with the edit tool active fails its first request. The request");
    lines.push("  succeeds only with the tool dropped, which is how live token numbers were");
    lines.push(
      "  measured. Probe results: read-only schema 200, edit schema 400, edit schema with",
    );
    lines.push("  top-level type:object 200.");
    lines.push("");
  } else {
    lines.push("Live validation skipped (run with --live to spend against api.deepseek.com).");
    lines.push("");
  }

  lines.push("## Interpretation");
  lines.push("");
  lines.push("See README.md next to this harness for the method, caveats, and what the");
  lines.push("numbers mean for a user.");
  lines.push("");

  writeFileSync(reportPath, lines.join("\n"));

  process.stdout.write(`\nreport:     ${reportPath}\n`);
  process.stdout.write(`metrics:    ${metricsPath}\n`);
  process.stdout.write(
    `\nprefix tokens (local estimate): sypi ${result.sypi.counts.prefix.tokens} | pi ${result.pi.counts.prefix.tokens} | delta ${result.deltaSypiOverPi.tokens}\n`,
  );
  if (liveRecords.length > 0) {
    process.stdout.write(
      `live spend: ${formatUsd(metrics.totalLiveSpendUsd)} (from real API usage)\n`,
    );
  }
}

function basenameOnly(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index === -1 ? path : path.slice(index + 1);
}

await main();
