import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { type Component, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { AgentSession } from "../../../core/agent-session.ts";
import { areExperimentalFeaturesEnabled } from "../../../core/experimental.ts";
import type { ReadonlyFooterDataProvider } from "../../../core/footer-data-provider.ts";
import { addUsageToTotals, createUsageTotals } from "../../../core/usage-totals.ts";
import { activityMessage, toolActivity, type ActivityPhrase } from "../../../core/tui/activity.ts";
import { keyText } from "./keybinding-hints.ts";
import { theme, type ThemeColor } from "../theme/theme.ts";

const RESPONSIVE_FOOTER_MAX_COLUMNS = 80;
const FOOTER_SEPARATOR = " · ";

type ActivitySource = Pick<typeof toolActivity, "current">;

export type FooterSegmentId =
  | "activity"
  | "control"
  | "model"
  | "profile"
  | "path"
  | "usage"
  | "detail";

/** One status-footer fact, ordered by its survival priority. */
export interface FooterSegment {
  readonly id: FooterSegmentId;
  readonly text: string;
  readonly role: ThemeColor;
  readonly priority: number;
  readonly sticky?: boolean;
  readonly elastic?: boolean;
  readonly minimumWidth?: number;
}

function normalizeFooterWidth(width: number): number {
  return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
}

function segmentLineWidth(segments: readonly FooterSegment[]): number {
  return (
    segments.reduce((total, segment) => total + visibleWidth(segment.text), 0) +
    Math.max(0, segments.length - 1) * visibleWidth(FOOTER_SEPARATOR)
  );
}

function lowerPriorityIndex(
  segments: readonly FooterSegment[],
  predicate: (segment: FooterSegment) => boolean,
): number {
  let index = -1;
  for (let current = 0; current < segments.length; current += 1) {
    const segment = segments[current];
    if (segment === undefined || !predicate(segment)) continue;
    const selected = index < 0 ? undefined : segments[index];
    if (selected === undefined || segment.priority <= selected.priority) index = current;
  }
  return index;
}

/**
 * Fits footer segments by shrinking elastic text before removing a lower-priority
 * peer. Segment text stays raw until final paint so truncation remains ANSI- and
 * wide-cell-aware.
 */
export function fitFooterSegments(
  width: number,
  source: readonly FooterSegment[],
): readonly FooterSegment[] {
  const available = normalizeFooterWidth(width);
  const segments = source.map((segment) => ({ ...segment }));

  while (segments.length > 0 && segmentLineWidth(segments) > available) {
    const candidate = lowerPriorityIndex(segments, (segment) => segment.sticky !== true);
    if (candidate < 0) break;
    const segment = segments[candidate];
    if (segment === undefined) break;
    if (
      segment.elastic === true &&
      visibleWidth(segment.text) > Math.max(1, segment.minimumWidth ?? 1)
    ) {
      const currentWidth = visibleWidth(segment.text);
      const overflow = segmentLineWidth(segments) - available;
      const minimum = Math.max(1, segment.minimumWidth ?? 1);
      const target = Math.max(minimum, currentWidth - overflow);
      segments[candidate] = { ...segment, text: truncateToWidth(segment.text, target, "…") };
      continue;
    }
    segments.splice(candidate, 1);
  }

  return segments;
}

function compactKeyLabel(key: string): string {
  return key.replace(/escape/giu, "esc");
}

function latestAssistantFailed(session: AgentSession): boolean {
  const entries = session.sessionManager.getEntries();
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
    return entry.message.stopReason === "error";
  }
  return false;
}

function footerWorkspaceLabel(cwd: string): string | undefined {
  const resolved = resolve(cwd);
  const name = basename(resolved);
  return name === "" ? undefined : sanitizeStatusText(name);
}

/**
 * Sanitize text for display in a single-line status.
 * Removes newlines, tabs, carriage returns, and other control characters.
 */
function sanitizeStatusText(text: string): string {
  // Replace newlines, tabs, carriage returns with space, then collapse multiple spaces
  return text
    .replace(/[\r\n\t]/g, " ")
    .replace(/ +/g, " ")
    .trim();
}

/**
 * Format token counts for compact footer display.
 */
export function formatTokens(count: number): string {
  if (count < 1000) return count.toString();
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1000000) return `${Math.round(count / 1000)}k`;
  if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
  return `${Math.round(count / 1000000)}M`;
}

export function formatCwdForFooter(cwd: string, home: string | undefined): string {
  if (!home) return cwd;

  const resolvedCwd = resolve(cwd);
  const resolvedHome = resolve(home);
  const relativeToHome = relative(resolvedHome, resolvedCwd);
  const isInsideHome =
    relativeToHome === "" ||
    (relativeToHome !== ".." &&
      !relativeToHome.startsWith(`..${sep}`) &&
      !isAbsolute(relativeToHome));

  if (!isInsideHome) return cwd;
  return relativeToHome === "" ? "~" : `~${sep}${relativeToHome}`;
}

/**
 * Footer component that shows pwd, token stats, and context usage.
 * Computes token/context stats from session, gets branch and core/extension statuses from provider.
 */
export class FooterComponent implements Component {
  private autoCompactEnabled = true;
  private session: AgentSession;
  private footerData: ReadonlyFooterDataProvider;
  private activity: ActivitySource;

  constructor(
    session: AgentSession,
    footerData: ReadonlyFooterDataProvider,
    activity: ActivitySource = toolActivity,
  ) {
    this.session = session;
    this.footerData = footerData;
    this.activity = activity;
  }

  setSession(session: AgentSession): void {
    this.session = session;
  }

  setAutoCompactEnabled(enabled: boolean): void {
    this.autoCompactEnabled = enabled;
  }

  /**
   * No-op: git branch caching now handled by provider.
   * Kept for compatibility with existing call sites in interactive-mode.
   */
  invalidate(): void {
    // No-op: git branch is cached/invalidated by provider
  }

  /**
   * Clean up resources.
   * Git watcher cleanup now handled by provider.
   */
  dispose(): void {
    // Git watcher cleanup handled by provider
  }

  render(width: number): string[] {
    const columns = normalizeFooterWidth(width);
    if (columns <= RESPONSIVE_FOOTER_MAX_COLUMNS) {
      return this.paint(this.renderResponsive(columns), columns);
    }

    const state = this.session.state;

    // Calculate cumulative usage from ALL session entries (not just post-compaction messages)
    const usageTotals = createUsageTotals();
    let latestCacheHitRate: number | undefined;

    for (const entry of this.session.sessionManager.getEntries()) {
      if (entry.type === "message" && entry.message.role === "assistant" && entry.message.usage) {
        addUsageToTotals(usageTotals, entry.message.usage);

        const latestPromptTokens =
          entry.message.usage.input +
          entry.message.usage.cacheRead +
          entry.message.usage.cacheWrite;
        latestCacheHitRate =
          latestPromptTokens > 0
            ? (entry.message.usage.cacheRead / latestPromptTokens) * 100
            : undefined;
      } else if (
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.usage
      ) {
        addUsageToTotals(usageTotals, entry.message.usage);
      } else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
        addUsageToTotals(usageTotals, entry.usage);
      }
    }

    // Calculate context usage from session (handles compaction correctly).
    // After compaction, tokens are unknown until the next LLM response.
    const contextUsage = this.session.getContextUsage();
    const contextWindow = contextUsage?.contextWindow ?? state.model?.contextWindow ?? 0;
    const contextPercentValue = contextUsage?.percent ?? 0;
    const contextPercent = contextUsage?.percent !== null ? contextPercentValue.toFixed(1) : "?";

    // Replace home directory with ~
    let pwd = formatCwdForFooter(
      this.session.sessionManager.getCwd(),
      process.env["HOME"] || process.env["USERPROFILE"],
    );

    // Add git branch if available
    const branch = this.footerData.getGitBranch();
    if (branch) {
      pwd = `${pwd} (${branch})`;
    }

    // Add session name if set
    const sessionName = this.session.sessionManager.getSessionName();
    if (sessionName) {
      pwd = `${pwd} • ${sessionName}`;
    }

    // Build stats line
    const statsParts = [];
    if (usageTotals.input) statsParts.push(`↑${formatTokens(usageTotals.input)}`);
    if (usageTotals.output) statsParts.push(`↓${formatTokens(usageTotals.output)}`);
    if (usageTotals.cacheRead) statsParts.push(`R${formatTokens(usageTotals.cacheRead)}`);
    if (usageTotals.cacheWrite) statsParts.push(`W${formatTokens(usageTotals.cacheWrite)}`);
    if (
      (usageTotals.cacheRead > 0 || usageTotals.cacheWrite > 0) &&
      latestCacheHitRate !== undefined
    ) {
      statsParts.push(`CH${latestCacheHitRate.toFixed(1)}%`);
    }

    // Kimi Coding is subscription-backed despite using API-key authentication.
    const usingSubscription = state.model
      ? state.model.provider === "kimi-coding" ||
        this.session.modelRuntime.isUsingOAuth(state.model.provider)
      : false;
    if (usageTotals.cost || usingSubscription) {
      const costStr = `$${usageTotals.cost.toFixed(3)}${usingSubscription ? " (sub)" : ""}`;
      statsParts.push(costStr);
    }

    // Colorize context percentage based on usage
    let contextPercentStr: string;
    const autoIndicator = this.autoCompactEnabled ? " (auto)" : "";
    const contextPercentDisplay =
      contextPercent === "?"
        ? `?/${formatTokens(contextWindow)}${autoIndicator}`
        : `${contextPercent}%/${formatTokens(contextWindow)}${autoIndicator}`;
    if (contextPercentValue > 90) {
      contextPercentStr = theme.fg("error", contextPercentDisplay);
    } else if (contextPercentValue > 70) {
      contextPercentStr = theme.fg("warning", contextPercentDisplay);
    } else {
      contextPercentStr = contextPercentDisplay;
    }
    statsParts.push(contextPercentStr);
    if (areExperimentalFeaturesEnabled()) {
      statsParts.push(`${theme.fg("dim", "•")} ${theme.bold(theme.fg("warning", "xp"))}`);
    }

    let statsLeft = statsParts.join(" ");

    // Add model name on the right side, plus thinking level if model supports it
    const modelName = state.model?.id || "no-model";
    const activeProfile = this.session.getActiveProfileName();

    let statsLeftWidth = visibleWidth(statsLeft);

    // If statsLeft is too wide, truncate it
    if (statsLeftWidth > width) {
      statsLeft = truncateToWidth(statsLeft, width, "...");
      statsLeftWidth = visibleWidth(statsLeft);
    }

    // Calculate available space for padding (minimum 2 spaces between stats and model)
    const minPadding = 2;

    // Add thinking level indicator if model supports reasoning
    let rightSideWithoutProvider = `${activeProfile} • ${modelName}`;
    if (state.model?.reasoning) {
      const thinkingLevel = state.thinkingLevel || "off";
      rightSideWithoutProvider = `${rightSideWithoutProvider} • ${
        thinkingLevel === "off" ? "thinking off" : thinkingLevel
      }`;
    }

    // Prepend the provider in parentheses if there are multiple providers and there's enough room
    let rightSide = rightSideWithoutProvider;
    const model = state.model;
    if (this.footerData.getAvailableProviderCount() > 1 && model) {
      rightSide = `(${model.provider}) ${rightSideWithoutProvider}`;
      if (statsLeftWidth + minPadding + visibleWidth(rightSide) > width) {
        // Too wide, fall back
        rightSide = rightSideWithoutProvider;
      }
    }

    const rightSideWidth = visibleWidth(rightSide);
    const totalNeeded = statsLeftWidth + minPadding + rightSideWidth;

    let statsLine: string;
    if (totalNeeded <= width) {
      // Both fit - add padding to right-align model
      const padding = " ".repeat(width - statsLeftWidth - rightSideWidth);
      statsLine = statsLeft + padding + rightSide;
    } else {
      // Need to truncate right side
      const availableForRight = width - statsLeftWidth - minPadding;
      if (availableForRight > 0) {
        const truncatedRight = truncateToWidth(rightSide, availableForRight, "");
        const truncatedRightWidth = visibleWidth(truncatedRight);
        const padding = " ".repeat(Math.max(0, width - statsLeftWidth - truncatedRightWidth));
        statsLine = statsLeft + padding + truncatedRight;
      } else {
        // Not enough space for right side at all
        statsLine = statsLeft;
      }
    }

    // Apply dim to each part separately. statsLeft may contain color codes (for context %)
    // that end with a reset, which would clear an outer dim wrapper. So we dim the parts
    // before and after the colored section independently.
    const dimStatsLeft = theme.fg("dim", statsLeft);
    const remainder = statsLine.slice(statsLeft.length); // padding + rightSide
    const dimRemainder = theme.fg("dim", remainder);

    const pwdLine = truncateToWidth(theme.fg("dim", pwd), width, theme.fg("dim", "..."));
    const lines = [pwdLine, dimStatsLeft + dimRemainder];

    // Add core and extension statuses on a single line, sorted by key alphabetically
    const coreStatuses = this.footerData.getCoreStatuses?.() ?? new Map<string, string>();
    const extensionStatuses = this.footerData.getExtensionStatuses();
    const statuses = [...coreStatuses.entries(), ...extensionStatuses.entries()];
    if (statuses.length > 0) {
      const sortedStatuses = statuses
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([, text]) => sanitizeStatusText(text));
      const statusLine = sortedStatuses.join(" ");
      // Truncate to terminal width with dim ellipsis for consistency with footer style
      lines.push(truncateToWidth(statusLine, width, theme.fg("dim", "...")));
    }

    return this.paint(lines, columns);
  }

  private paint(lines: readonly string[], columns: number): string[] {
    return lines.map((line) => theme.surfaceFor("footer", line, columns));
  }

  private renderResponsive(width: number): string[] {
    const state = this.session.state;
    const usageTotals = createUsageTotals();
    for (const entry of this.session.sessionManager.getEntries()) {
      if (entry.type === "message" && entry.message.role === "assistant" && entry.message.usage) {
        addUsageToTotals(usageTotals, entry.message.usage);
      } else if (
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.usage
      ) {
        addUsageToTotals(usageTotals, entry.message.usage);
      } else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
        addUsageToTotals(usageTotals, entry.usage);
      }
    }

    const running =
      this.session.isStreaming || this.session.isBashRunning || this.session.isCompacting;
    const failed = !running && latestAssistantFailed(this.session);
    const controlKey = compactKeyLabel(keyText(running ? "app.interrupt" : "app.exit"));
    const control: FooterSegment = {
      id: "control",
      text: `${controlKey || (running ? "esc" : "ctrl+d")} ${running ? "cancel" : "exit"}`,
      role: "muted",
      priority: 100,
      sticky: true,
      minimumWidth: 4,
    };
    const activity: FooterSegment = running
      ? {
          id: "activity",
          text: responsiveActivityText(this.activity.current(), control.text, width),
          role: "accent",
          priority: 100,
          sticky: true,
          minimumWidth: 4,
        }
      : failed
        ? {
            id: "activity",
            text: "error",
            role: "error",
            priority: 100,
            sticky: true,
            minimumWidth: 3,
          }
        : {
            id: "activity",
            text: "ready",
            role: "success",
            priority: 100,
            sticky: true,
            minimumWidth: 3,
          };

    const segments: FooterSegment[] = [activity, control];
    if (state.model) {
      segments.push({ id: "model", text: state.model.id, role: "text", priority: 80 });
      segments.push({
        id: "profile",
        text: `p:${this.session.getActiveProfileName()}`,
        role: "muted",
        priority: 70,
      });
      segments.push({
        id: "detail",
        text: `t:${state.thinkingLevel || "off"}`,
        role: "muted",
        priority: 60,
      });
    }

    const workspace = footerWorkspaceLabel(this.session.sessionManager.getCwd());
    const branch = this.footerData.getGitBranch();
    const path = [workspace, branch === null ? undefined : branch].filter(
      (value): value is string => value !== undefined && value !== "",
    );
    if (path.length > 0) {
      segments.push({
        id: "path",
        text: path.join("@"),
        role: "dim",
        priority: 50,
        elastic: true,
        minimumWidth: 4,
      });
    }

    const contextUsage = this.session.getContextUsage();
    const usage = responsiveUsageText(usageTotals, contextUsage?.percent);
    if (usage) {
      const contextPercent = contextUsage?.percent ?? 0;
      segments.push({
        id: "usage",
        text: usage,
        role: contextPercent > 90 ? "error" : contextPercent > 70 ? "warning" : "dim",
        priority: 40,
        elastic: true,
        minimumWidth: 4,
      });
    }

    const statusCount =
      (this.footerData.getCoreStatuses?.().size ?? 0) + this.footerData.getExtensionStatuses().size;
    if (statusCount > 0) {
      segments.push({
        id: "detail",
        text: `${statusCount} ${statusCount === 1 ? "notice" : "notices"}`,
        role: "muted",
        priority: 30,
        elastic: true,
        minimumWidth: 3,
      });
    }

    const fitted = fitFooterSegments(width, segments);
    const line = fitted
      .map((segment) => theme.fg(segment.role, segment.text))
      .join(theme.fg("dim", FOOTER_SEPARATOR));
    return [visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…")];
  }
}

function responsiveActivityText(
  activity: ActivityPhrase | undefined,
  control: string,
  width: number,
): string {
  const room = Math.max(1, width - visibleWidth(control) - visibleWidth(FOOTER_SEPARATOR));
  return activityMessage(activity, Math.min(32, room));
}

function responsiveUsageText(
  usage: ReturnType<typeof createUsageTotals>,
  contextPercent: number | null | undefined,
): string | undefined {
  const parts: string[] = [];
  if (usage.input > 0) parts.push(`↑${formatTokens(usage.input)}`);
  if (usage.output > 0) parts.push(`↓${formatTokens(usage.output)}`);
  if (contextPercent !== null && contextPercent !== undefined)
    parts.push(`ctx ${contextPercent.toFixed(0)}%`);
  return parts.length === 0 ? undefined : parts.join(" ");
}
