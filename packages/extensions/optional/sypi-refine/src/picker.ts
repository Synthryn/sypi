import {
  getSelectListTheme,
  mountBoard,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  decodeKittyPrintable,
  getKeybindings,
  SelectList,
  type Component,
  type RenderContext,
  type SelectItem,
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

function printable(value: string): boolean {
  if (value === "") return false;
  return !Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
  });
}

class ModelList implements Component {
  readonly cancelClaim;
  readonly inputLayer: TuiInputLayer;
  private filter = "";
  private readonly list: SelectList;
  private readonly requestRender: () => void;
  private readonly styleFilter: (value: string) => string;

  constructor(list: SelectList, requestRender: () => void, styleFilter: (value: string) => string) {
    this.list = list;
    this.requestRender = requestRender;
    this.styleFilter = styleFilter;
    this.cancelClaim = list.cancelClaim;
    this.inputLayer = {
      pointerPolicy: list.inputLayer.pointerPolicy,
      handleInput: (event): void => {
        if (event.type === "key") this.handleInput(event.data);
        else list.inputLayer.handleInput(event);
      },
    };
  }

  render(width: number, context?: RenderContext): string[] {
    const offset = this.filter === "" ? 0 : 1;
    return [
      ...(this.filter === "" ? [] : [this.styleFilter(`filter: ${this.filter}`)]),
      ...this.list.render(width, context?.offset(offset)),
    ];
  }

  invalidate(): void {
    this.list.invalidate();
  }

  handleInput(data: string): void {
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

  private apply(next: string): void {
    this.filter = next;
    this.list.setFilter(next);
    this.requestRender();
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
  const items: SelectItem[] = [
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
      const list = new SelectList(items, 12, getSelectListTheme(), {
        minPrimaryColumnWidth: 22,
        maxPrimaryColumnWidth: 52,
        regionIdPrefix: "refine-model",
      });
      const active = items.findIndex((item) => item.value === configuredReference);
      if (active >= 0) list.setSelectedIndex(active);
      list.onSelect = (item): void => done(item.value);
      list.onCancel = (): void => done(undefined);
      return new ModelList(list, host.requestRender, (value) => host.fg("muted", value));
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
