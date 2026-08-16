import {
  getSelectListTheme,
  mountBoard,
  SearchablePicker,
} from "@synthryn/sypi-coding-agent/extension-api";
import { getKeybindings } from "@synthryn/sypi-tui";
import {
  modelReference,
  parseModelReference,
  readRefineConfig,
  setConfiguredModel,
} from "./config.js";
import { sanitizePromptText } from "./model.js";
const CURRENT_MODEL = "current session model";
const PICKER_HINT = "type filter · up/down move · enter/click select · esc clear/close";
class ModelPicker {
  inputLayer;
  picker;
  requestRender;
  constructor(picker, requestRender) {
    this.picker = picker;
    this.requestRender = requestRender;
    this.inputLayer = {
      pointerPolicy: picker.inputLayer.pointerPolicy,
      handleInput: (event) => {
        if (event.type === "key") this.handleInput(event.data);
        else picker.inputLayer.handleInput(event);
      },
    };
  }
  get cancelClaim() {
    return this.picker.cancelClaim;
  }
  render(width, context) {
    return this.picker.render(width, context);
  }
  renderViewport(width, rows, context) {
    return this.picker.renderViewport(width, rows, context);
  }
  invalidate() {
    this.picker.invalidate();
  }
  handleInput(data) {
    const keybindings = getKeybindings();
    if (keybindings.matches(data, "tui.select.cancel") && this.picker.getQuery() !== "") {
      this.picker.setQuery("");
      this.requestRender();
      return;
    }
    const previousQuery = this.picker.getQuery();
    this.picker.handleInput(data);
    if (this.picker.getQuery() !== previousQuery) this.requestRender();
  }
  dispose() {
    this.picker.dispose();
  }
}
function availableModels(ctx) {
  try {
    const seen = new Set();
    return ctx.modelRegistry
      .getAvailable()
      .filter((model) => {
        const reference = `${model.provider}/${model.id}`;
        if (seen.has(reference)) return false;
        seen.add(reference);
        return true;
      })
      .map((model) => ({ provider: model.provider, id: model.id, name: model.name }))
      .toSorted((left, right) => modelReference(left).localeCompare(modelReference(right)));
  } catch (error) {
    ctx.ui.notify(`refine: ${error instanceof Error ? error.message : String(error)}`, "warning");
    return undefined;
  }
}
function isAvailable(models, selection) {
  return models.some((model) => model.provider === selection.provider && model.id === selection.id);
}
function applySelection(ctx, selection) {
  setConfiguredModel(ctx, selection);
  ctx.ui.notify(
    selection === undefined
      ? "refine: using the current session model"
      : `refine: model set to ${sanitizePromptText(modelReference(selection))}`,
    "info",
  );
}
export function setModelReference(ctx, reference) {
  const parsed = parseModelReference(reference);
  if (parsed.kind === "invalid") {
    ctx.ui.notify("refine: use /refine model current or /refine model <provider/model>", "warning");
    return;
  }
  if (parsed.kind === "current") {
    applySelection(ctx, undefined);
    return;
  }
  const models = availableModels(ctx);
  if (models === undefined) return;
  if (!isAvailable(models, parsed.selection)) {
    ctx.ui.notify(
      `refine: model ${modelReference(parsed.selection)} is not configured; run /refine model`,
      "warning",
    );
    return;
  }
  applySelection(ctx, parsed.selection);
}
export async function chooseRefineModel(ctx) {
  const models = availableModels(ctx);
  if (models === undefined) return;
  const configured = readRefineConfig(ctx.readScopedSettings("refine")).model;
  const currentDescription =
    ctx.model === undefined
      ? "follow the session when a model is available"
      : sanitizePromptText(`currently ${ctx.model.provider}/${ctx.model.id}`);
  const items = [
    { value: CURRENT_MODEL, label: "current session model", description: currentDescription },
    ...models.map((model) => ({
      value: modelReference(model),
      label: sanitizePromptText(modelReference(model)),
      description: sanitizePromptText(model.name),
    })),
  ];
  const configuredReference = configured === undefined ? CURRENT_MODEL : modelReference(configured);
  const chosen = await mountBoard(
    ctx,
    (done, host) => {
      const baseTheme = getSelectListTheme();
      const picker = new SearchablePicker({
        items,
        selectedValue: configuredReference,
        theme: {
          ...baseTheme,
          title: (text) => host.fg("muted", text),
          legend: (text) => host.fg("muted", text),
          match: (text) => host.fg("accent", text),
        },
        layout: {
          minPrimaryColumnWidth: 22,
          maxPrimaryColumnWidth: 52,
          regionIdPrefix: "refine-model",
        },
        maxVisibleRows: 12,
        legend: false,
        searchText: (item) => item.value,
        onSelect: ({ value }) => done(value),
        onCancel: () => done(undefined),
      });
      return new ModelPicker(picker, host.requestRender);
    },
    {
      height: "centered",
      title: "refine model",
      legend: () => [PICKER_HINT],
      cancelValue: () => undefined,
      dialog: async () => {
        const labels = items.map((item) => item.label);
        const label = await ctx.ui.select("refine: model", labels);
        return items.find((item) => item.label === label)?.value;
      },
      headless: () => undefined,
    },
  );
  if (chosen === undefined) return;
  if (chosen === CURRENT_MODEL) {
    applySelection(ctx, undefined);
    return;
  }
  const parsed = parseModelReference(chosen);
  if (parsed.kind === "model") applySelection(ctx, parsed.selection);
}
