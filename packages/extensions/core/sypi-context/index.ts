/**
 * sypi-context — the /tokens deep-dive: `context_report` tool plus the
 * `/tokens` (`/context`) command. Per-item tokens are honest chars/4 sums,
 * never rescaled; the header shows `ctx.getContextUsage()`'s total verbatim.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  bindTheme,
  genericToolCard,
  readSessionLedgerHistory,
  getSelectListTheme,
  toolCardRenderers,
} from "@synthryn/sypi-coding-agent/extension-api";

import { carvePrompt, type PromptItem } from "./measure.ts";
import { computeCost, toPromptSlice, toToolSlices, type TokenCounts } from "./composition.ts";
import {
  buildReportWithHistory,
  renderAuditLines,
  renderHistoryLines,
  renderMeteredLines,
  renderReportText,
  renderRoutingLines,
  renderSavingsLines,
  renderSpendLines,
  sessionLine,
  type ContextDeps,
  type ContextReport,
} from "./report.ts";
import type { RtkGain } from "./savings.ts";

import { type HintRef, renderUsageLines } from "./view.ts";
import { BOARD_HINT, createContextBoard, VIEW_ARGS, type ContextView } from "./board.ts";

export { fmtPercent, fmtTokens, mcpServerOf } from "./usage.ts";
export * from "./composition.ts";
export * from "./report.ts";
export * from "./routing.ts";
export * from "./savings.ts";
export { BOARD_HINT, createContextBoard, VIEW_ARGS } from "./board.ts";
export type { ContextView } from "./board.ts";

// ── the one tool ──────────────────────────────────────────────────────────────

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("composition"),
      Type.Literal("spend"),
      Type.Literal("audit"),
      Type.Literal("savings"),
      Type.Literal("metered"),
      Type.Literal("routing"),
      Type.Literal("history"),
    ],
    {
      description:
        "composition = context-window breakdown · spend = per-turn/per-subagent cost · " +
        "audit = per-MCP-server standing token cost · savings = per-plugin savings leaderboard · " +
        "metered = per-provider spend on paid (non-subscription) turns · " +
        "routing = provider/model usage plus retry outcomes · history = bounded daily saved-session trend",
    },
  ),
});

interface ToolDetails {
  op: ContextView;
  report: ContextReport;
}

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  details: ToolDetails | undefined;
  isError?: boolean;
}

function stringArgument(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function toolError(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

function expandedText(details: ToolDetails): string {
  const r = details.report;
  if (details.op === "composition") return renderUsageLines(r.usage).join("\n");
  if (details.op === "spend") {
    return [sessionLine(r), "", ...renderSpendLines(r.turns, r.subagents)].join("\n");
  }
  if (details.op === "audit") return renderAuditLines(r.audit).join("\n");
  if (details.op === "savings") return renderSavingsLines(r.savings).join("\n");
  if (details.op === "routing") return renderRoutingLines(r.routing).join("\n");
  if (details.op === "history") return renderHistoryLines(r.history).join("\n");
  return renderMeteredLines(r.metered).join("\n");
}

/**
 * The compact card spec for `context_report`: the shared package card (no glyph,
 * read-family hue), with the requested `op` as the header target, the report's
 * canonical first line as the one-line summary, and the full report body behind
 * ctrl+o. `execute` stores `expandedText(details)` as the result text, so the
 * generic full-text expansion reproduces the report verbatim — only the outer
 * chrome becomes the shared card.
 */
const contextCard = genericToolCard({
  target: (args) => stringArgument(args, "op") ?? "",
  summarize: (view, theme) => {
    const first = view.text.split("\n")[0]?.trim() ?? "";
    if (view.isError) return theme.fg("error", first || "error");
    return theme.fg("toolOutput", first || "done");
  },
});

// ── host wiring (injected via getDeps for testability) ───────────────────────

export type GetDeps = (api: ExtensionAPI, ctx: ExtensionContext) => ContextDeps;

function realDeps(api: ExtensionAPI, ctx: ExtensionContext): ContextDeps {
  const isOAuth = (provider: string, modelId: string): boolean => {
    const model = ctx.modelRegistry.find(provider, modelId);
    return model !== undefined && ctx.modelRegistry.isUsingOAuth(model);
  };
  const costOf = (modelId: string, tokens: TokenCounts): number | undefined => {
    const slash = modelId.indexOf("/");
    const model =
      slash > 0
        ? ctx.modelRegistry.find(modelId.slice(0, slash), modelId.slice(slash + 1))
        : ctx.modelRegistry.getAll().find((m) => m.id === modelId);
    if (model === undefined) return undefined;
    if (ctx.modelRegistry.isUsingOAuth(model)) return 0; // subscription turn
    return computeCost(model.cost, tokens);
  };
  const optionsFn = (ctx as Partial<ExtensionCommandContext>).getSystemPromptOptions;
  // Feature-detect additive 0.1 host support so older compatible hosts keep the entry fallback.
  const snapshotFn = (ctx as Partial<ExtensionContext>).getContextRuntimeSnapshot;
  const snapshot = typeof snapshotFn === "function" ? snapshotFn.call(ctx) : undefined;
  const snapshotItems = (): readonly PromptItem[] | undefined => {
    if (snapshot === undefined) return undefined;
    return carvePrompt(
      snapshot.systemPrompt,
      toPromptSlice(snapshot.systemPromptOptions),
      toToolSlices(
        api.getAllTools(),
        api.getActiveTools(),
        snapshot.systemPromptOptions.toolSnippets,
      ),
    );
  };
  return {
    cwd: ctx.cwd,
    getContextUsage: () => ctx.getContextUsage(),
    getSystemPrompt: () => snapshot?.systemPrompt ?? ctx.getSystemPrompt(),
    getSystemPromptOptions:
      typeof optionsFn === "function"
        ? optionsFn.bind(ctx)
        : snapshot === undefined
          ? undefined
          : () => snapshot.systemPromptOptions,
    getAllTools: () => api.getAllTools(),
    getActiveTools: () => api.getActiveTools(),
    getEntries: () => ctx.sessionManager.getEntries(),
    getFrozenItems: snapshotItems,
    getContextMessages: () => snapshot?.messages,
    isOAuth,
    costOf,
    readRtkGain: () => readRtkGain(api),
    getHistoryEntries: () => {
      const manager = ctx.sessionManager as Partial<{
        getSessionDir: () => string;
        getSessionFile: () => string | undefined;
      }>;
      if (typeof manager.getSessionDir !== "function") return Promise.resolve([]);
      const excludeSessionFile = manager.getSessionFile?.();
      return readSessionLedgerHistory(
        manager.getSessionDir(),
        excludeSessionFile === undefined ? {} : { excludeSessionFile },
      );
    },
  };
}

const RTK_GAIN_TTL_MS = 60_000;
const RTK_GAIN_TIMEOUT_MS = 4000;

/**
 * The tally, keyed by the host API object so it dies with the session instead
 * of outliving it in module scope. Cached ~60s including the unmeasured
 * outcomes: the CLI blocks up to 4s, and a profile that refuses the exec must
 * not be asked again on every report build.
 */
const rtkGainCache = new WeakMap<ExtensionAPI, { value: RtkGain; timestamp: number }>();

/** rtk ran (or could have) but produced no tally to report. */
const RTK_UNAVAILABLE: RtkGain = { measured: false, reason: "unavailable" };

/** `rtk gain -f json` output → the lifetime tally, or unavailable if it is not in there. */
function parseRtkGain(stdout: string): RtkGain {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return RTK_UNAVAILABLE;
  }
  if (typeof parsed !== "object" || parsed === null) return RTK_UNAVAILABLE;
  const summary = (parsed as Record<string, unknown>)["summary"];
  if (typeof summary !== "object" || summary === null) return RTK_UNAVAILABLE;
  const s = summary as Record<string, unknown>;
  const saved = s["total_saved"];
  if (typeof saved !== "number") return RTK_UNAVAILABLE;
  const commands = s["total_commands"];
  return {
    measured: true,
    tokensSaved: saved,
    events: typeof commands === "number" ? commands : 0,
  };
}

/**
 * rtk's own lifetime savings tally via `rtk gain -f json` (invoked as a CLI,
 * never imported). It goes through `api.exec` — the host's guarded seam — so a
 * profile that denies command execution denies this too; spawning it directly
 * would run a binary the user never got the chance to refuse. A refusal, a
 * failed run, or output without the tally all degrade to an unmeasured row,
 * never to a zero-savings figure.
 */
async function readRtkGain(api: ExtensionAPI): Promise<RtkGain> {
  const now = Date.now();
  const cached = rtkGainCache.get(api);
  if (cached !== undefined && now - cached.timestamp < RTK_GAIN_TTL_MS) return cached.value;
  let value: RtkGain;
  try {
    const result = await api.exec("rtk", ["gain", "-f", "json"], { timeout: RTK_GAIN_TIMEOUT_MS });
    // An exit code means rtk itself ran and failed. A seam that withholds the
    // command rejects instead, and that rejection is the only signal an
    // extension can tell apart from the tool's own failure.
    value = result.code === 0 ? parseRtkGain(result.stdout) : RTK_UNAVAILABLE;
  } catch {
    value = { measured: false, reason: "refused" };
  }
  rtkGainCache.set(api, { value, timestamp: now });
  return value;
}

function parseView(arg: string): ContextView {
  const a = arg.trim().toLowerCase();
  if (a === "spend" || a === "cost" || a === "b") return "spend";
  if (a === "audit" || a === "mcp") return "audit";
  if (a === "savings" || a === "saved" || a === "gain") return "savings";
  if (a === "metered" || a === "paid" || a === "$") return "metered";
  if (a === "routing" || a === "routes" || a === "provider") return "routing";
  if (a === "history" || a === "trend" || a === "over-time") return "history";
  return "composition";
}

/**
 * Wire the `context_report` tool and `/tokens` command (with `/context` alias)
 * against the session-owned immutable runtime snapshot.
 */
export function register(api: ExtensionAPI, getDeps: GetDeps): void {
  api.registerTool<typeof parameters, ToolDetails | undefined>({
    ...toolCardRenderers("context_report", contextCard),
    name: "context_report",
    label: "Tokens",
    description:
      "Inspect the session's context window, spend, and token savings. " +
      "op:composition returns the exact per-item context breakdown (system prompt, tools split " +
      "system/custom/MCP, memory files, skills, user/agent/thinking/tool-call messages, per-tool " +
      "output, free space) — honest chars/4 sums with the host total verbatim. op:spend returns " +
      "per-turn and per-subagent token+dollar cost, ranked. op:audit returns the per-MCP-server " +
      "standing token cost of the tool surface. op:savings returns the per-plugin savings " +
      "leaderboard (rtk + compaction + toolresult + …). op:metered returns per-provider spend on " +
      "paid (non-subscription) turns. op:routing returns live-session provider/model usage components " +
      "only; retries remain unavailable because session entries do not persist retry events.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<ToolResult> {
      // Fail closed: SyPi validates against `parameters`, but never trust raw input.
      if (!Check(parameters, params)) {
        return toolError(
          "context_report: op must be composition|spend|audit|savings|metered|routing|history",
        );
      }
      const report = await buildReportWithHistory(getDeps(api, ctx));
      const details: ToolDetails = { op: params.op, report };
      const text = expandedText(details);
      return { content: [{ type: "text", text }], details };
    },
  });

  // /tokens is the human command; /context is an alias for the same handler.
  const handler = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
    const view = parseView(args);
    const report = await buildReportWithHistory(getDeps(api, ctx));

    if (ctx.mode !== "tui" || !ctx.hasUI) {
      ctx.ui.notify(renderReportText(report), "info");
      return;
    }

    // Centered floating card: the wide frame lets the composition view
    // lay its map + dotted-leader legend out side-by-side. The frame draws the
    // title on its top rule and the per-view legend on its bottom rule, fed the
    // live hint via the shared ref the board updates on each render.
    const hint: HintRef = { text: BOARD_HINT };
    if (typeof ctx.ui.runBoard !== "function") {
      ctx.ui.notify(renderReportText(report), "info");
      return;
    }
    await ctx.ui.runBoard({
      factory: (_tui, _theme, _keybindings, done) =>
        createContextBoard(
          view,
          report,
          getSelectListTheme(),
          bindTheme(ctx.ui.theme).fg,
          () => done(),
          hint,
        ),
      frame: {
        title: "tokens",
        // A fixed large modal: roomier than the normal default, and never
        // reflowed as the board cycles views or the legend grows.
        size: "large",
        legend: () => [hint.text],
        cancelValue: () => undefined,
      },
      dialog: async () => ctx.ui.notify(renderReportText(report), "info"),
      headless: () => ctx.ui.notify(renderReportText(report), "info"),
    });
  };

  api.registerCommand("tokens", {
    description: `what's eating context now + what's saving it: /tokens [${VIEW_ARGS}]`,
    handler,
  });
  api.registerCommand("context", {
    description:
      "alias of /tokens — context composition, spend, MCP audit, savings, metered, routing, history",
    hidden: true,
    handler,
  });
}

export default function (api: ExtensionAPI): void {
  register(api, realDeps);
}
