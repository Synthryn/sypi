import { getSelectListTheme, mountBoard } from "@synthryn/sypi-coding-agent/extension-api";
import { decodeKittyPrintable, getKeybindings, SelectList } from "@synthryn/sypi-tui";
import {
  modelReference,
  parseModelReference,
  readRefineConfig,
  setConfiguredModel,
} from "./config.js";
import { sanitizePromptText } from "./model.js";
const CURRENT_MODEL = "current session model";
const PICKER_HINT = "type filter · up/down move · enter/click select · esc clear/close";
function printable(value) {
  if (value === "") return false;
  return !Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
  });
}
class ModelList {
  cancelClaim;
  inputLayer;
  filter = "";
  list;
  requestRender;
  styleFilter;
  constructor(list, requestRender, styleFilter) {
    this.list = list;
    this.requestRender = requestRender;
    this.styleFilter = styleFilter;
    this.cancelClaim = list.cancelClaim;
    this.inputLayer = {
      pointerPolicy: list.inputLayer.pointerPolicy,
      handleInput: (event) => {
        if (event.type === "key") this.handleInput(event.data);
        else list.inputLayer.handleInput(event);
      },
    };
  }
  render(width, context) {
    const offset = this.filter === "" ? 0 : 1;
    return [
      ...(this.filter === "" ? [] : [this.styleFilter(`filter: ${this.filter}`)]),
      ...this.list.render(width, context?.offset(offset)),
    ];
  }
  invalidate() {
    this.list.invalidate();
  }
  handleInput(data) {
    const keybindings = getKeybindings();
    if (keybindings.matches(data, "tui.select.cancel")) {
      if (this.filter !== "") this.apply("");
      else this.list.handleInput(data);
      return;
    }
    if (keybindings.matches(data, "tui.editor.deleteCharBackward")) {
      if (this.filter !== "") this.apply(Array.from(this.filter).slice(0, -1).join(""));
      return;
    }
    const character = decodeKittyPrintable(data) ?? data;
    if (printable(character)) {
      this.apply(this.filter + character);
      return;
    }
    this.list.handleInput(data);
  }
  apply(next) {
    this.filter = next;
    this.list.setFilter(next);
    this.requestRender();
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
      const list = new SelectList(items, 12, getSelectListTheme(), {
        minPrimaryColumnWidth: 22,
        maxPrimaryColumnWidth: 52,
        regionIdPrefix: "refine-model",
      });
      const active = items.findIndex((item) => item.value === configuredReference);
      if (active >= 0) list.setSelectedIndex(active);
      list.onSelect = (item) => done(item.value);
      list.onCancel = () => done(undefined);
      return new ModelList(list, host.requestRender, (value) => host.fg("muted", value));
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
