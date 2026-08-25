import {
  mountBoard,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type InputEvent,
  type InputEventResult,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { AutocompleteItem } from "@synthryn/sypi-tui";
import { createHomeBoard, HOME_HINT } from "./board.ts";
import { configuredModelLabel } from "./config.ts";
import { runRefineFlow, type RefineFlowDependencies } from "./flow.ts";
import { stripRefineMarker } from "./marker.ts";
import { chooseRefineModel, setModelReference } from "./picker.ts";

export interface RefineDependencies extends RefineFlowDependencies {
  readonly run?: (draft: string, ctx: ExtensionContext) => Promise<void>;
}

const USAGE = "refine: use /refine, /refine <draft>, /refine model, or add exact trailing -refine";

function completions(prefix: string): AutocompleteItem[] | null {
  const values: AutocompleteItem[] = [
    { value: "model", label: "model", description: "choose the rewrite model" },
    { value: "help", label: "help", description: "show invocation forms" },
  ];
  const matches = values.filter((item) => item.value.startsWith(prefix.toLowerCase()));
  return matches.length === 0 ? null : matches;
}

async function openHome(
  ctx: ExtensionCommandContext,
  run: (draft: string, context: ExtensionContext) => Promise<void>,
): Promise<void> {
  const action = await mountBoard<"draft" | "model" | undefined>(
    ctx,
    (done, host) => createHomeBoard(host.theme, done),
    {
      height: "centered",
      title: "refine",
      legend: (): string[] => [HOME_HINT],
      cancelValue: (): undefined => undefined,
      dialog: async (): Promise<"draft" | "model" | undefined> => {
        const selected = await ctx.ui.select("refine", ["refine a draft", "choose model"]);
        return selected === "refine a draft"
          ? "draft"
          : selected === "choose model"
            ? "model"
            : undefined;
      },
      headless: (): undefined => undefined,
    },
  );
  if (action === "model") {
    await chooseRefineModel(ctx);
    return;
  }
  if (action !== "draft") return;
  const draft = await ctx.ui.editor("refine: draft");
  if (draft !== undefined) await run(draft, ctx);
}

async function handleCommand(
  args: string,
  ctx: ExtensionCommandContext,
  run: (draft: string, context: ExtensionContext) => Promise<void>,
): Promise<void> {
  const trimmed = args.trim();
  if (trimmed === "") {
    await openHome(ctx, run);
    return;
  }
  if (trimmed === "help") {
    ctx.ui.notify(USAGE, "info");
    return;
  }
  if (trimmed === "model") {
    await chooseRefineModel(ctx);
    return;
  }
  if (trimmed.startsWith("model ")) {
    setModelReference(ctx, trimmed.slice("model ".length));
    return;
  }
  await run(trimmed, ctx);
}

async function handleMarker(
  text: string,
  images: InputEvent["images"],
  ctx: ExtensionContext,
  run: (draft: string, context: ExtensionContext) => Promise<void>,
): Promise<InputEventResult> {
  const draft = stripRefineMarker(text);
  if (draft === undefined) return { action: "continue" };
  if (images !== undefined && images.length > 0) {
    ctx.ui.notify("refine: image input sent unchanged; refine supports text drafts", "warning");
    return { action: "transform", text: draft, images };
  }
  if (!ctx.hasUI) {
    ctx.ui.notify("refine: review unavailable; input sent unchanged", "warning");
    return { action: "transform", text: draft };
  }
  if (draft.trim() === "") {
    ctx.ui.notify("refine: add a draft before -refine", "warning");
    return { action: "handled" };
  }
  await run(draft, ctx);
  return { action: "handled" };
}

export function registerRefine(api: ExtensionAPI, dependencies: RefineDependencies = {}): void {
  const run =
    dependencies.run ??
    ((draft: string, ctx: ExtensionContext): Promise<void> =>
      runRefineFlow(draft, ctx, {
        ...(dependencies.complete === undefined ? {} : { complete: dependencies.complete }),
        ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
      }));

  api.registerCommand("refine", {
    description: "Rewrite a draft prompt, compare it, and choose what reaches the editor",
    getArgumentCompletions: completions,
    handler: (args, ctx): Promise<void> => handleCommand(args, ctx, run),
  });
  api.registerSettingsRoute({
    id: "extension-refine-model",
    category: "interaction",
    label: "refine model",
    description:
      "choose whether prompt rewrites follow the session or use another configured model",
    currentValue: (): string => configuredModelLabel(api.readRegistrationScopedSettings("refine")),
    open: chooseRefineModel,
  });
  api.on("input", (event, ctx): Promise<InputEventResult> | InputEventResult => {
    if (event.source === "extension") return { action: "continue" };
    return handleMarker(event.text, event.images, ctx, run);
  });
}

export default registerRefine;
