/**
 * Working Indicator Extension
 *
 * Demonstrates `ctx.ui.setWorkingIndicator()` for customizing the inline
 * working indicator shown while sypi is streaming a response.
 *
 * Usage:
 *   sypi --extension site/docs/extend/extension-examples/working-indicator.ts
 *
 * Commands:
 *   /working-indicator           Show current mode
 *   /working-indicator dot       Use a static dot indicator
 *   /working-indicator pulse     Use a custom animated indicator
 *   /working-indicator none      Hide the indicator entirely
 *   /working-indicator spinner   Restore an animated spinner
 *   /working-indicator reset     Restore sypi's default spinner
 */

import type {
  ExtensionAPI,
  ExtensionContext,
  Theme,
  ThemeColor,
  WorkingIndicatorOptions,
} from "@synthryn/sypi-coding-agent";

type WorkingIndicatorMode = "dot" | "none" | "pulse" | "spinner" | "default";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/**
 * Name a role and let the theme answer, rather than naming a colour: an
 * indicator written this way follows whichever theme the user picked.
 */
const CYCLE: readonly ThemeColor[] = [
  "accent",
  "mdLink",
  "success",
  "warning",
  "mdHeading",
  "borderAccent",
];
const HIDDEN_INDICATOR: WorkingIndicatorOptions = {
  frames: [],
};

function role(index: number): ThemeColor {
  return CYCLE[index % CYCLE.length] ?? "accent";
}

function getIndicator(
  mode: WorkingIndicatorMode,
  theme: Theme,
): WorkingIndicatorOptions | undefined {
  switch (mode) {
    case "dot":
      return {
        frames: [theme.fg(role(0), "●")],
      };
    case "none":
      return HIDDEN_INDICATOR;
    case "pulse":
      return {
        frames: [
          theme.fg(role(0), "·"),
          theme.fg(role(2), "•"),
          theme.fg(role(4), "●"),
          theme.fg(role(5), "•"),
        ],
        intervalMs: 120,
      };
    case "spinner":
      return {
        frames: SPINNER_FRAMES.map((frame, index) => theme.fg(role(index), frame)),
        intervalMs: 80,
      };
    case "default":
      return undefined;
  }
}

function describeMode(mode: WorkingIndicatorMode): string {
  switch (mode) {
    case "dot":
      return "static dot";
    case "none":
      return "hidden";
    case "pulse":
      return "custom pulse";
    case "spinner":
      return "custom spinner";
    case "default":
      return "sypi default spinner";
  }
}

export default function (api: ExtensionAPI) {
  let mode: WorkingIndicatorMode = "spinner";

  const applyIndicator = (ctx: ExtensionContext) => {
    ctx.ui.setWorkingIndicator(getIndicator(mode, ctx.ui.theme));
    ctx.ui.setStatus(
      "working-indicator",
      ctx.ui.theme.fg("dim", `Indicator: ${describeMode(mode)}`),
    );
  };

  api.on("session_start", async (_event, ctx) => {
    applyIndicator(ctx);
  });

  api.registerCommand("working-indicator", {
    description: "Set the streaming working indicator: dot, pulse, none, spinner, or reset.",
    handler: async (args, ctx) => {
      const nextMode = args.trim().toLowerCase();
      if (!nextMode) {
        ctx.ui.notify(`Working indicator: ${describeMode(mode)}`, "info");
        return;
      }

      if (
        nextMode !== "dot" &&
        nextMode !== "none" &&
        nextMode !== "pulse" &&
        nextMode !== "spinner" &&
        nextMode !== "reset"
      ) {
        ctx.ui.notify("Usage: /working-indicator [dot|pulse|none|spinner|reset]", "error");
        return;
      }

      mode = nextMode === "reset" ? "default" : nextMode;
      applyIndicator(ctx);
      ctx.ui.notify(`Working indicator set to: ${describeMode(mode)}`, "info");
    },
  });
}
