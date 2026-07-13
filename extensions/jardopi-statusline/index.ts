/**
 * jardopi-statusline — detailed HUD + subscription windows (PLAN ext #8, H2).
 *
 * Multi-line widget refreshed on turn_end + model_select:
 *   L1: model · context% · tokens ↑/↓ · $cost · tps
 *   L2: profile · branch (+↑N unpushed) · goal
 *   one compact row per authed provider: `Claude  5h ▓▓▓░░ 42%  7d ▓░░░░ 18% ↺2h04`
 * Narrow terminals collapse the provider rows to a single compact line.
 * Usage comes from core (cached ~60s); rendering is pure and unit-tested.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  activeProfile,
  getUsage,
  readProfile,
  type ProviderUsage,
  type UsageWindow,
} from "../../core/index.ts";

const WIDGET_KEY = "jardopi-statusline";
const PROVIDERS: Array<{ id: string; label: string }> = [
  { id: "anthropic", label: "Claude" },
  { id: "openai", label: "OpenAI" },
  { id: "xai", label: "Grok" },
];
/** Below this width the provider rows collapse to one compact line. */
const NARROW_COLUMNS = 80;

export interface HudState {
  modelName: string;
  contextPercent?: number;
  tokensUp?: number;
  tokensDown?: number;
  costUsd?: number;
  tps?: number;
  profile: string;
  branch?: string;
  unpushed?: number;
  goal?: string;
  usage: Array<{ label: string; usage: ProviderUsage }>;
  columns: number;
}

export function bar(utilization: number): string {
  const filled = Math.max(0, Math.min(5, Math.round((utilization / 100) * 5)));
  return "▓".repeat(filled) + "░".repeat(5 - filled);
}

export function formatReset(resetsAt: string | undefined, now: number): string {
  if (resetsAt === undefined) return "";
  const ms = Date.parse(resetsAt) - now;
  if (Number.isNaN(ms) || ms <= 0) return "↺now";
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `↺${h}h${String(m).padStart(2, "0")}` : `↺${m}m`;
}

function windowSegment(label: string, window: UsageWindow | undefined): string | undefined {
  if (window === undefined) return undefined;
  return `${label} ${bar(window.utilization)} ${Math.round(window.utilization)}%`;
}

export function providerRow(label: string, usage: ProviderUsage, now: number): string {
  const segments = [
    windowSegment("5h", usage.fiveHour),
    windowSegment("7d", usage.sevenDay),
  ].filter((seg): seg is string => seg !== undefined);
  const reset = formatReset(usage.fiveHour?.resetsAt ?? usage.sevenDay?.resetsAt, now);
  return `${label.padEnd(7)}${segments.join("  ")}${reset === "" ? "" : `  ${reset}`}`.trimEnd();
}

export function providerCompact(label: string, usage: ProviderUsage, now: number): string {
  const parts: string[] = [];
  if (usage.fiveHour !== undefined) parts.push(`${Math.round(usage.fiveHour.utilization)}%`);
  if (usage.sevenDay !== undefined) parts.push(`${Math.round(usage.sevenDay.utilization)}%`);
  const reset = formatReset(usage.fiveHour?.resetsAt ?? usage.sevenDay?.resetsAt, now);
  return `${label} ${parts.join("/")}${reset === "" ? "" : ` ${reset}`}`;
}

export function renderHud(state: HudState, now: number): string[] {
  const l1: string[] = [state.modelName];
  if (state.contextPercent !== undefined) l1.push(`ctx ${Math.round(state.contextPercent)}%`);
  if (state.tokensUp !== undefined || state.tokensDown !== undefined) {
    l1.push(`↑${state.tokensUp ?? 0} ↓${state.tokensDown ?? 0}`);
  }
  if (state.costUsd !== undefined) l1.push(`$${state.costUsd.toFixed(2)}`);
  if (state.tps !== undefined) l1.push(`${state.tps.toFixed(0)} tps`);

  const l2: string[] = [state.profile];
  if (state.branch !== undefined) {
    l2.push(
      state.unpushed !== undefined && state.unpushed > 0
        ? `${state.branch} ↑${state.unpushed}`
        : state.branch,
    );
  }
  if (state.goal !== undefined) l2.push(`◎ ${state.goal}`);

  const lines = [l1.join(" · "), l2.join(" · ")];
  if (state.usage.length === 0) return lines;

  if (state.columns < NARROW_COLUMNS) {
    lines.push(state.usage.map((u) => providerCompact(u.label, u.usage, now)).join(" · "));
  } else {
    for (const u of state.usage) lines.push(providerRow(u.label, u.usage, now));
  }
  return lines;
}

async function gitStatus(
  pi: ExtensionAPI,
  cwd: string,
): Promise<{ branch?: string; unpushed?: number }> {
  try {
    const branchResult = await pi.exec("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], {
      timeout: 2000,
    });
    if (branchResult.code !== 0) return {};
    const branch = branchResult.stdout.trim();
    const countResult = await pi.exec("git", ["-C", cwd, "rev-list", "--count", "@{u}..HEAD"], {
      timeout: 2000,
    });
    const unpushed =
      countResult.code === 0 ? Number.parseInt(countResult.stdout.trim(), 10) : Number.NaN;
    return Number.isNaN(unpushed) ? { branch } : { branch, unpushed };
  } catch {
    return {};
  }
}

function readActiveGoal(
  entries: readonly { type: string; customType?: string; data?: unknown }[],
): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry?.type === "custom" && entry.customType === "jardopi.goal") {
      const data = entry.data;
      if (typeof data === "object" && data !== null && "goal" in data) {
        const goal = (data as { goal: unknown }).goal;
        if (typeof goal === "object" && goal !== null && "text" in goal) {
          return String((goal as { text: unknown }).text);
        }
        return undefined;
      }
    }
  }
  return undefined;
}

export default function (pi: ExtensionAPI): void {
  const refresh = async (ctx: {
    cwd: string;
    hasUI: boolean;
    model?: unknown;
    ui: { setWidget: (key: string, lines: string[]) => void };
    sessionManager: {
      getEntries: () => Array<{ type: string; customType?: string; data?: unknown }>;
    };
    getContextUsage?: () => { tokens?: number; contextWindow?: number } | undefined;
  }): Promise<void> => {
    if (!ctx.hasUI) return;
    const now = Date.now();
    const model = ctx.model;
    const modelName =
      typeof model === "object" && model !== null && "name" in model
        ? String((model as { name: unknown }).name)
        : "model";

    const usage: Array<{ label: string; usage: ProviderUsage }> = [];
    for (const provider of PROVIDERS) {
      const providerUsage = await getUsage(provider.id);
      if (providerUsage !== undefined) usage.push({ label: provider.label, usage: providerUsage });
    }

    const git = await gitStatus(pi, ctx.cwd);
    const profile = activeProfile(ctx.cwd);
    // touch profile file so a bad profile name still renders the raw name
    readProfile(profile);
    const contextUsage = ctx.getContextUsage?.();
    const contextPercent =
      contextUsage?.tokens !== undefined &&
      contextUsage.contextWindow !== undefined &&
      contextUsage.contextWindow > 0
        ? (contextUsage.tokens / contextUsage.contextWindow) * 100
        : undefined;

    const state: HudState = {
      modelName,
      profile,
      usage,
      columns: process.stdout.columns ?? 100,
      ...(contextPercent !== undefined ? { contextPercent } : {}),
      ...(git.branch !== undefined ? { branch: git.branch } : {}),
      ...(git.unpushed !== undefined ? { unpushed: git.unpushed } : {}),
      ...((): { goal?: string } => {
        const goal = readActiveGoal(ctx.sessionManager.getEntries());
        return goal !== undefined ? { goal } : {};
      })(),
    };
    ctx.ui.setWidget(WIDGET_KEY, renderHud(state, now));
  };

  pi.on("turn_end", async (_event, ctx) => {
    await refresh(ctx as Parameters<typeof refresh>[0]);
  });
  pi.on("model_select", async (_event, ctx) => {
    await refresh(ctx as Parameters<typeof refresh>[0]);
  });
  pi.on("session_start", async (_event, ctx) => {
    await refresh(ctx as Parameters<typeof refresh>[0]);
  });
}
