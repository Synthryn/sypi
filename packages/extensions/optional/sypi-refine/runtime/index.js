import { mountBoard } from "@synthryn/sypi-coding-agent/extension-api";
import { createHomeBoard, HOME_HINT } from "./board.js";
import { configuredModelLabel } from "./config.js";
import { runRefineFlow } from "./flow.js";
import { stripRefineMarker } from "./marker.js";
import { chooseRefineModel, setModelReference } from "./picker.js";
const USAGE = "refine: use /refine, /refine <draft>, /refine model, or add exact trailing -refine";
function completions(prefix) {
  const values = [
    { value: "model", label: "model", description: "choose the rewrite model" },
    { value: "help", label: "help", description: "show invocation forms" },
  ];
  const matches = values.filter((item) => item.value.startsWith(prefix.toLowerCase()));
  return matches.length === 0 ? null : matches;
}
async function openHome(ctx, run) {
  const action = await mountBoard(ctx, (done, host) => createHomeBoard(host.theme, done), {
    height: "centered",
    title: "refine",
    legend: () => [HOME_HINT],
    cancelValue: () => undefined,
    dialog: async () => {
      const selected = await ctx.ui.select("refine", ["refine a draft", "choose model"]);
      return selected === "refine a draft"
        ? "draft"
        : selected === "choose model"
          ? "model"
          : undefined;
    },
    headless: () => undefined,
  });
  if (action === "model") {
    await chooseRefineModel(ctx);
    return;
  }
  if (action !== "draft") return;
  const draft = await ctx.ui.editor("refine: draft");
  if (draft !== undefined) await run(draft, ctx);
}
async function handleCommand(args, ctx, run) {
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
async function handleMarker(text, images, ctx, run) {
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
export function registerRefine(api, dependencies = {}) {
  const run =
    dependencies.run ??
    ((draft, ctx) =>
      runRefineFlow(draft, ctx, {
        ...(dependencies.complete === undefined ? {} : { complete: dependencies.complete }),
        ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
      }));
  api.registerCommand("refine", {
    description: "Rewrite a draft prompt, compare it, and choose what reaches the editor",
    getArgumentCompletions: completions,
    handler: (args, ctx) => handleCommand(args, ctx, run),
  });
  api.registerSettingsRoute({
    id: "extension-refine-model",
    category: "interaction",
    label: "refine model",
    description:
      "choose whether prompt rewrites follow the session or use another configured model",
    currentValue: () => configuredModelLabel(api.readRegistrationScopedSettings("refine")),
    open: chooseRefineModel,
  });
  api.on("input", (event, ctx) => {
    if (event.source === "extension") return { action: "continue" };
    return handleMarker(event.text, event.images, ctx, run);
  });
}
export default registerRefine;
