import {
  usageSurfaceFromSnapshot,
  type ExtensionAPI,
  type UsageSurface,
} from "@synthryn/sypi-coding-agent";
import type { AutocompleteItem } from "@synthryn/sypi-tui";
import { boundTheme } from "./statusline-core.ts";
import { PROVIDERS, type StatuslineSettings } from "./statusline-state.ts";
import { resolveThresholds } from "./usage.ts";
import { createUsageBoard, USAGE_LEGEND, usageSummaryLine } from "./usage-board.ts";

// ── /usage ──────────────────────────────────────────────────────────────────

/**
 * `/usage` is the footer's detail view: the same ledger, spelled out. Standing
 * state, so it opens a board; an argument names one provider and takes
 * the one-line fast path, which is also what a host with no UI gets.
 */
export function registerUsageCommand(pi: ExtensionAPI, current: () => StatuslineSettings): void {
  pi.registerCommand("usage", {
    description:
      "Where the subscription windows stand: /usage opens the board, /usage <provider> is a fast-path",
    getArgumentCompletions: (prefix): AutocompleteItem[] | null => {
      const matches = PROVIDERS.filter((provider) => provider.id.startsWith(prefix));
      return matches.length === 0
        ? null
        : matches.map((provider) => ({
            value: provider.id,
            label: provider.id,
            description: provider.label,
          }));
    },
    handler: async (args, ctx): Promise<void> => {
      const arg = args.trim().toLowerCase();
      if (arg !== "" && !PROVIDERS.some((provider) => provider.id === arg)) {
        const known = PROVIDERS.map((provider) => provider.id).join(", ");
        ctx.ui.notify(`usage: unknown provider "${arg}" - try one of ${known}`, "error");
        return;
      }
      // One read serves both shapes; naming a provider narrows what it reports,
      // never which providers the ledger got folded for.
      const read = async (): Promise<UsageSurface> => {
        const full = usageSurfaceFromSnapshot(await ctx.ui.readUsageSnapshot({ refresh: true }));
        if (arg === "") return full;
        return { ...full, rows: full.rows.filter((row) => row.id === arg) };
      };
      let surface: UsageSurface;
      try {
        surface = await read();
      } catch (error) {
        ctx.ui.notify(
          `usage: could not read the ledger - ${error instanceof Error ? error.message : String(error)}`,
          "warning",
        );
        return;
      }
      if (arg !== "") {
        ctx.ui.notify(usageSummaryLine(surface, Date.now()), "info");
        return;
      }
      const settings = current();
      const notifySummary = (): void =>
        ctx.ui.notify(usageSummaryLine(surface, Date.now()), "info");
      await ctx.ui.runBoard({
        factory: (tui, _theme, _keybindings, done) =>
          createUsageBoard({
            surface,
            thresholds: resolveThresholds(
              surface.thresholds,
              settings.usageThresholdsSet ? settings.usageThresholds : undefined,
            ),
            fg: boundTheme(ctx.ui.theme).fg,
            now: Date.now,
            refresh: read,
            requestRender: () => tui.requestRender(),
            done: () => done(),
          }),
        frame: { title: "usage", legend: () => [USAGE_LEGEND], cancelValue: () => undefined },
        dialog: async () => notifySummary(),
        headless: () => notifySummary(),
      });
    },
  });
}
