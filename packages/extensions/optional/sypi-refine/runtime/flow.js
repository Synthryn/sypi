import { mountBoard, mountFramedOverlay } from "@synthryn/sypi-coding-agent/extension-api";
import { CancellableLoader } from "@synthryn/sypi-tui";
import { createReviewBoard, REVIEW_HINT } from "./board.js";
import { modelReference, readRefineConfig } from "./config.js";
import {
  callRefineModel,
  MAX_DRAFT_CHARACTERS,
  missingAnchors,
  sanitizePromptText,
  usageSummary,
} from "./model.js";
function resolveModel(ctx) {
  const config = readRefineConfig(ctx.readScopedSettings("refine"));
  if (config.issue !== undefined) ctx.ui.notify(`refine: ${config.issue}`, "warning");
  if (config.model === undefined) {
    if (ctx.model === undefined) {
      ctx.ui.notify("refine: no current model; run /refine model", "warning");
      return undefined;
    }
    return { model: ctx.model, label: `${ctx.model.provider}/${ctx.model.id}` };
  }
  let models;
  try {
    models = ctx.modelRegistry.getAvailable();
  } catch (error) {
    ctx.ui.notify(`refine: ${error instanceof Error ? error.message : String(error)}`, "warning");
    return undefined;
  }
  const model = models.find(
    (candidate) =>
      candidate.provider === config.model?.provider && candidate.id === config.model.id,
  );
  if (model === undefined) {
    ctx.ui.notify(
      `refine: selected model ${modelReference(config.model)} is unavailable; run /refine model`,
      "warning",
    );
    return undefined;
  }
  return { model, label: modelReference(config.model) };
}
async function invoke(ctx, draft, resolved, signal, dependencies) {
  try {
    const auth = await ctx.modelRegistry.getApiKeyAndHeaders(resolved.model);
    if (!auth.ok) return { status: "error", message: auth.error };
    return callRefineModel(draft, resolved.model, auth, signal, dependencies);
  } catch (error) {
    if (signal.aborted) return { status: "cancelled" };
    return { status: "error", message: error instanceof Error ? error.message : String(error) };
  }
}
async function invokeWithProgress(ctx, draft, resolved, dependencies) {
  if (ctx.mode !== "tui") {
    const controller = new AbortController();
    ctx.ui.setStatus("refine", `refine: rewriting with ${sanitizePromptText(resolved.label)}`);
    try {
      return await invoke(ctx, draft, resolved, controller.signal, dependencies);
    } finally {
      ctx.ui.setStatus("refine", undefined);
    }
  }
  const overlay = mountFramedOverlay(
    ctx.ui,
    (tui, theme, _keybindings, done) => {
      const controller = new AbortController();
      const loader = new CancellableLoader(
        tui,
        (text) => theme.fg("accent", text),
        (text) => theme.fg("muted", text),
        `rewriting with ${sanitizePromptText(resolved.label)}`,
      );
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        done(result);
      };
      loader.onAbort = () => {
        controller.abort();
        finish({ status: "cancelled" });
      };
      void invoke(ctx, draft, resolved, controller.signal, dependencies).then(finish);
      return {
        render: (width) => loader.render(width),
        handleInput: (data) => loader.handleInput(data),
        invalidate: () => loader.invalidate(),
        dispose: () => {
          settled = true;
          controller.abort();
          loader.dispose();
        },
      };
    },
    {
      title: "refine draft",
      size: "small",
      legend: () => ["esc cancel"],
      cancelValue: () => ({ status: "cancelled" }),
      viewport: () => ({
        columns: process.stdout.columns,
        rows: process.stdout.rows,
      }),
    },
  );
  return overlay.result;
}
async function review(ctx, original, rewrite, model, usage) {
  const content = {
    original,
    rewrite,
    model,
    usage,
    missing: missingAnchors(original, rewrite),
  };
  return mountBoard(
    ctx,
    (done, host) => createReviewBoard(content, host.theme, host.requestRender, done),
    {
      height: "centered",
      title: "refine review",
      legend: () => [REVIEW_HINT],
      cancelValue: () => "keep",
      dialog: async () => {
        const choices =
          content.missing.length === 0
            ? [
                { action: "accept", label: "use rewrite" },
                { action: "edit", label: "edit rewrite" },
                { action: "retry", label: "retry" },
                { action: "keep", label: "keep original" },
              ]
            : [
                { action: "edit", label: "edit rewrite · recommended" },
                { action: "accept", label: "use rewrite anyway" },
                { action: "retry", label: "retry" },
                { action: "keep", label: "keep original" },
              ];
        const limit = 1_200;
        const preview = (value) => {
          const characters = Array.from(sanitizePromptText(value));
          return characters.length <= limit
            ? characters.join("")
            : `${characters.slice(0, limit).join("")}\n…`;
        };
        const issue =
          content.missing.length === 0
            ? "exact anchors preserved"
            : `${content.missing.length} exact anchor${content.missing.length === 1 ? "" : "s"} missing`;
        const title = `refine: review\n\noriginal\n${preview(content.original)}\n\nrewrite\n${preview(content.rewrite)}\n\n${issue}`;
        const selected = await ctx.ui.select(
          title,
          choices.map((choice) => choice.label),
        );
        return choices.find((choice) => choice.label === selected)?.action ?? "keep";
      },
      headless: () => "keep",
    },
  );
}
function restore(ctx, original, message) {
  ctx.ui.setEditorText(original);
  ctx.ui.notify(message, "info");
}
export async function runRefineFlow(source, ctx, dependencies = {}) {
  const original = source;
  if (original.trim() === "") {
    ctx.ui.notify("refine: enter a draft to rewrite", "warning");
    return;
  }
  if (original.length > MAX_DRAFT_CHARACTERS) {
    ctx.ui.setEditorText(original);
    ctx.ui.notify(
      `refine: draft exceeds ${MAX_DRAFT_CHARACTERS} characters; shorten it before retrying`,
      "warning",
    );
    return;
  }
  if (!ctx.hasUI) {
    ctx.ui.setEditorText(original);
    ctx.ui.notify("refine: review requires an interactive UI", "warning");
    return;
  }
  if (!ctx.isIdle()) {
    restore(ctx, original, "refine: wait for the current run to finish");
    return;
  }
  const resolved = resolveModel(ctx);
  if (resolved === undefined) {
    ctx.ui.setEditorText(original);
    return;
  }
  for (;;) {
    const result = await invokeWithProgress(ctx, original, resolved, dependencies);
    if (result.status === "cancelled") {
      restore(ctx, original, "refine: draft unchanged");
      return;
    }
    if (result.status === "error") {
      ctx.ui.setEditorText(original);
      ctx.ui.notify(`refine: ${result.message}`, "warning");
      return;
    }
    let candidate = result.rewrite;
    for (;;) {
      const action = await review(
        ctx,
        original,
        candidate,
        resolved.label,
        usageSummary(result.usage, !ctx.modelRegistry.isUsingOAuth(resolved.model)),
      );
      if (action === "accept") {
        ctx.ui.setEditorText(candidate);
        ctx.ui.notify(
          candidate === original ? "refine: draft already ready" : "refine: rewrite ready",
          "info",
        );
        return;
      }
      if (action === "keep") {
        restore(ctx, original, "refine: draft unchanged");
        return;
      }
      if (action === "retry") break;
      const edited = await ctx.ui.editor("refine: edit rewrite", candidate);
      if (edited !== undefined && edited.trim() !== "") candidate = edited;
    }
  }
}
