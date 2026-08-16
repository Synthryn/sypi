import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";

const COMPACT_THRESHOLD_TOKENS = 100_000;

function triggerCompaction(ctx: ExtensionContext, customInstructions?: string) {
  if (ctx.hasUI) {
    ctx.ui.notify("Compaction started", "info");
  }
  ctx.compact({
    customInstructions,
    onComplete: () => {
      if (ctx.hasUI) {
        ctx.ui.notify("Compaction completed", "info");
      }
    },
    onError: (error) => {
      if (ctx.hasUI) {
        ctx.ui.notify(`Compaction failed: ${error.message}`, "error");
      }
    },
  });
}

export default function (api: ExtensionAPI) {
  let previousTokens: number | null | undefined;

  api.on("turn_end", (_event, ctx) => {
    const usage = ctx.getContextUsage();
    const currentTokens = usage?.tokens ?? null;
    if (currentTokens === null) {
      return;
    }

    const crossedThreshold =
      previousTokens !== undefined &&
      previousTokens !== null &&
      previousTokens <= COMPACT_THRESHOLD_TOKENS;
    previousTokens = currentTokens;
    if (!crossedThreshold || currentTokens <= COMPACT_THRESHOLD_TOKENS) {
      return;
    }
    triggerCompaction(ctx);
  });

  api.registerCommand("trigger-compact", {
    description: "Trigger compaction immediately",
    handler: async (args, ctx) => {
      const instructions = args.trim() || undefined;
      triggerCompaction(ctx, instructions);
    },
  });
}
