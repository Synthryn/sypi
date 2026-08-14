import {
  mountBoard,
  mountFramedOverlay,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { Api, Model } from "@synthryn/sypi-ai/compat";
import { CancellableLoader, type Component } from "@synthryn/sypi-tui";
import { createReviewBoard, REVIEW_HINT, type RefineReviewAction } from "./board.ts";
import { modelReference, readRefineConfig } from "./config.ts";
import {
  callRefineModel,
  MAX_DRAFT_CHARACTERS,
  missingAnchors,
  sanitizePromptText,
  type CompleteRefine,
  type RefineCallResult,
  type RefineModelDependencies,
  usageSummary,
} from "./model.ts";

export interface RefineFlowDependencies {
  readonly complete?: CompleteRefine;
  readonly now?: () => number;
}

interface ResolvedModel {
  readonly model: Model<Api>;
  readonly label: string;
}

function resolveModel(ctx: ExtensionContext): ResolvedModel | undefined {
  const config = readRefineConfig(ctx.readScopedSettings("refine"));
  if (config.issue !== undefined) ctx.ui.notify(`refine: ${config.issue}`, "warning");
  if (config.model === undefined) {
    if (ctx.model === undefined) {
      ctx.ui.notify("refine: no current model; run /refine model", "warning");
      return undefined;
    }
    return { model: ctx.model, label: `${ctx.model.provider}/${ctx.model.id}` };
  }
  let models: Model<Api>[];
  try {
    models = ctx.modelRegistry.getAvailable();
  } catch (error: unknown) {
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

async function invoke(
  ctx: ExtensionContext,
  draft: string,
  resolved: ResolvedModel,
  signal: AbortSignal,
  dependencies: RefineModelDependencies,
): Promise<RefineCallResult> {
  try {
    const auth = await ctx.modelRegistry.getApiKeyAndHeaders(resolved.model);
    if (!auth.ok) return { status: "error", message: auth.error };
    return callRefineModel(draft, resolved.model, auth, signal, dependencies);
  } catch (error: unknown) {
    if (signal.aborted) return { status: "cancelled" };
    return { status: "error", message: error instanceof Error ? error.message : String(error) };
  }
}

async function invokeWithProgress(
  ctx: ExtensionContext,
  draft: string,
  resolved: ResolvedModel,
  dependencies: RefineModelDependencies,
): Promise<RefineCallResult> {
  if (ctx.mode !== "tui") {
    const controller = new AbortController();
    ctx.ui.setStatus("refine", `refine: rewriting with ${sanitizePromptText(resolved.label)}`);
    try {
      return await invoke(ctx, draft, resolved, controller.signal, dependencies);
    } finally {
      ctx.ui.setStatus("refine", undefined);
    }
  }

  const overlay = mountFramedOverlay<RefineCallResult>(
    ctx.ui,
    (tui, theme, _keybindings, done): Component & { dispose(): void } => {
      const controller = new AbortController();
      const loader = new CancellableLoader(
        tui,
        (text) => theme.fg("accent", text),
        (text) => theme.fg("muted", text),
        `rewriting with ${sanitizePromptText(resolved.label)}`,
      );
      let settled = false;
      const finish = (result: RefineCallResult): void => {
        if (settled) return;
        settled = true;
        done(result);
      };
      loader.onAbort = (): void => {
        controller.abort();
        finish({ status: "cancelled" });
      };
      void invoke(ctx, draft, resolved, controller.signal, dependencies).then(finish);
      return {
        render: (width: number): string[] => loader.render(width),
        handleInput: (data: string): void => loader.handleInput(data),
        invalidate: (): void => loader.invalidate(),
        dispose: (): void => {
          settled = true;
          controller.abort();
          loader.dispose();
        },
      };
    },
    {
      title: "refine draft",
      size: "small",
      legend: (): string[] => ["esc cancel"],
      cancelValue: (): RefineCallResult => ({ status: "cancelled" }),
      viewport: (): { columns?: number; rows?: number } => ({
        columns: process.stdout.columns,
        rows: process.stdout.rows,
      }),
    },
  );
  return overlay.result;
}

async function review(
  ctx: ExtensionContext,
  original: string,
  rewrite: string,
  model: string,
  usage: string,
): Promise<RefineReviewAction> {
  const content = {
    original,
    rewrite,
    model,
    usage,
    missing: missingAnchors(original, rewrite),
  };
  return mountBoard<RefineReviewAction>(
    ctx,
    (done, host) => createReviewBoard(content, host.theme, host.requestRender, done),
    {
      height: "centered",
      title: "refine review",
      legend: (): string[] => [REVIEW_HINT],
      cancelValue: (): RefineReviewAction => "keep",
      dialog: async (): Promise<RefineReviewAction> => {
        const choices: ReadonlyArray<{
          readonly action: RefineReviewAction;
          readonly label: string;
        }> =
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
        const preview = (value: string): string => {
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
      headless: (): RefineReviewAction => "keep",
    },
  );
}

function restore(ctx: ExtensionContext, original: string, message: string): void {
  ctx.ui.setEditorText(original);
  ctx.ui.notify(message, "info");
}

export async function runRefineFlow(
  source: string,
  ctx: ExtensionContext,
  dependencies: RefineFlowDependencies = {},
): Promise<void> {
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
