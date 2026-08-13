import {
  getSelectListTheme,
  mountBoard,
  SearchablePicker,
  type ExtensionContext,
  type PickerItem,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  getKeybindings,
  type Component,
  type RenderContext,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import {
  modelReference,
  parseModelReference,
  readRefineConfig,
  setConfiguredModel,
  type RefineModelSelection,
} from "./config.ts";
import { sanitizePromptText } from "./model.ts";

const CURRENT_MODEL = "current session model";
const PICKER_HINT = "type filter · up/down move · enter/click select · esc clear/close";

class ModelPicker implements Component {
  readonly inputLayer: TuiInputLayer;
  private readonly picker: SearchablePicker<string>;
  private readonly requestRender: () => void;

  constructor(picker: SearchablePicker<string>, requestRender: () => void) {
    this.picker = picker;
    this.requestRender = requestRender;
    this.inputLayer = {
      pointerPolicy: picker.inputLayer.pointerPolicy,
      handleInput: (event): void => {
        if (event.type === "key") this.handleInput(event.data);
        else picker.inputLayer.handleInput(event);
      },
    };
  }

  get cancelClaim() {
    return this.picker.cancelClaim;
  }

  render(width: number, context?: RenderContext): string[] {
    return this.picker.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.picker.renderViewport(width, rows, context);
  }

  invalidate(): void {
    this.picker.invalidate();
  }

  handleInput(data: string): void {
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

  dispose(): void {
    this.picker.dispose();
  }
}

interface AvailableModel {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
}

function availableModels(ctx: ExtensionContext): AvailableModel[] | undefined {
  try {
    const seen = new Set<string>();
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
  } catch (error: unknown) {
    ctx.ui.notify(`refine: ${error instanceof Error ? error.message : String(error)}`, "warning");
    return undefined;
  }
}

function isAvailable(models: readonly AvailableModel[], selection: RefineModelSelection): boolean {
  return models.some((model) => model.provider === selection.provider && model.id === selection.id);
}

function applySelection(ctx: ExtensionContext, selection: RefineModelSelection | undefined): void {
  setConfiguredModel(ctx, selection);
  ctx.ui.notify(
    selection === undefined
      ? "refine: using the current session model"
      : `refine: model set to ${sanitizePromptText(modelReference(selection))}`,
    "info",
  );
}

export function setModelReference(ctx: ExtensionContext, reference: string): void {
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

export async function chooseRefineModel(ctx: ExtensionContext): Promise<void> {
  const models = availableModels(ctx);
  if (models === undefined) return;
  const configured = readRefineConfig(ctx.readScopedSettings("refine")).model;
  const currentDescription =
    ctx.model === undefined
      ? "follow the session when a model is available"
      : sanitizePromptText(`currently ${ctx.model.provider}/${ctx.model.id}`);
  const items: PickerItem<string>[] = [
    { value: CURRENT_MODEL, label: "current session model", description: currentDescription },
    ...models.map((model) => ({
      value: modelReference(model),
      label: sanitizePromptText(modelReference(model)),
      description: sanitizePromptText(model.name),
    })),
  ];
  const configuredReference = configured === undefined ? CURRENT_MODEL : modelReference(configured);
  const chosen = await mountBoard<string | undefined>(
    ctx,
    (done, host) => {
      const baseTheme = getSelectListTheme();
      const picker = new SearchablePicker<string>({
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
        onSelect: ({ value }): void => done(value),
        onCancel: (): void => done(undefined),
      });
      return new ModelPicker(picker, host.requestRender);
    },
    {
      height: "centered",
      title: "refine model",
      legend: (): string[] => [PICKER_HINT],
      cancelValue: (): string | undefined => undefined,
      dialog: async (): Promise<string | undefined> => {
        const labels = items.map((item) => item.label);
        const label = await ctx.ui.select("refine: model", labels);
        return items.find((item) => item.label === label)?.value;
      },
      headless: (): string | undefined => undefined,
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
