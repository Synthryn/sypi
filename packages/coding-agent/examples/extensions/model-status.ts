/**
 * Model status extension - shows model changes in the status bar.
 *
 * Demonstrates the `model_select` hook which fires when the model changes
 * via /model command, Ctrl+P cycling, or session restore.
 *
 * Usage: sypi -e ./model-status.ts
 */

import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";

export default function (api: ExtensionAPI) {
  api.on("model_select", async (event, ctx) => {
    const { model, source } = event;

    // Format model identifiers
    const next = `${model.provider}/${model.id}`;

    // Show notification on change
    if (source !== "restore") {
      ctx.ui.notify(`Model: ${next}`, "info");
    }

    // Update status bar with current model
    ctx.ui.setStatus("model", `🤖 ${model.id}`);
  });
}
