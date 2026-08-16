import { type Api, type Model, modelsAreEqual } from "@synthryn/sypi-ai";
import {
  type RenderContext,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import { ICONS } from "../../../core/tui/statusline/hud-types.ts";
import { theme } from "../theme/theme.ts";

export interface ModelItem {
  provider: string;
  id: string;
  model: Model<Api>;
}

type FastModelMetadata = Pick<Model<Api>, "id" | "serviceTier" | "speed">;

export interface ProviderItem {
  id: string | undefined;
  count: number;
}

export type ModelPaneFocus = "providers" | "models";

const MODEL_PANE_GUTTER = 3;
const MODEL_LIST_ROW_BUDGET = 10;
const FAST_MODEL_ID = /(?:^|-)fast(?:-|$)/iu;

function padPane(line: string, width: number): string {
  const clipped = truncateToWidth(line, width, "…");
  return `${clipped}${" ".repeat(Math.max(0, width - visibleWidth(clipped)))}`;
}

function providerIcon(provider: string): string {
  switch (provider) {
    case "anthropic":
      return ICONS.claude;
    case "openai":
      return ICONS.openai;
    case "xai":
      return ICONS.grok;
    default:
      return ICONS.agent;
  }
}

export function isFastModel(model: FastModelMetadata): boolean {
  return model.speed === "fast" || model.serviceTier === "priority" || FAST_MODEL_ID.test(model.id);
}

export function fastModelMarker(model: FastModelMetadata): string {
  return isFastModel(model) ? theme.fg("warning", ICONS.warning) : "";
}

export function fastModelPricingNotice(model: FastModelMetadata): string | undefined {
  return isFastModel(model)
    ? theme.fg("warning", `${ICONS.warning} fast pricing may cost more`)
    : undefined;
}

export function getProviderItems(models: readonly ModelItem[]): ProviderItem[] {
  const counts = new Map<string, number>();
  for (const model of models) {
    counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1);
  }
  return [
    { id: undefined, count: models.length },
    ...[...counts.entries()]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([id, count]) => ({ id, count })),
  ];
}

export interface ModelSelectorWorkspaceState {
  readonly allModels: readonly ModelItem[];
  readonly filteredModels: readonly ModelItem[];
  readonly selectedIndex: number;
  readonly currentModel: Model<Api> | undefined;
  readonly providerIndex: number;
  readonly paneFocus: ModelPaneFocus;
  readonly errorMessage: string | undefined;
  readonly refreshStatusMessage: string;
  readonly refreshStatusSuccess: boolean;
  readonly searchText: string;
}

export interface ModelSelectorWorkspaceActions {
  readonly setPaneFocus: (focus: ModelPaneFocus) => void;
  readonly moveProvider: (delta: -1 | 1) => void;
  readonly moveModel: (delta: -1 | 1) => void;
  readonly selectProvider: (index: number, id: string | undefined) => void;
  readonly selectModel: (index: number) => void;
  readonly activateModel: (model: Model<Api>) => void;
  readonly dismiss: () => void;
}

export function renderModelSelectorWorkspace(
  width: number,
  context: RenderContext | undefined,
  searchLines: readonly string[],
  state: ModelSelectorWorkspaceState,
  actions: ModelSelectorWorkspaceActions,
): string[] {
  const safeWidth = Math.max(1, Math.floor(width));
  const providerWidth = Math.min(
    30,
    Math.max(22, Math.floor((safeWidth - MODEL_PANE_GUTTER) * 0.34)),
  );
  const modelWidth = Math.max(1, safeWidth - providerWidth - MODEL_PANE_GUTTER);
  const providerCount = Math.max(0, getProviderItems(state.allModels).length - 1);
  const current = state.currentModel;
  const header = [
    theme.bold(theme.fg("accent", "choose a model")),
    theme.fg(
      "muted",
      `${state.allModels.length} model${state.allModels.length === 1 ? "" : "s"} · ${providerCount} provider${providerCount === 1 ? "" : "s"}`,
    ),
    theme.fg(
      "dim",
      current === undefined ? "no current model" : `current · ${current.provider}/${current.id}`,
    ),
  ];
  if (state.errorMessage !== undefined) header.push(theme.fg("error", state.errorMessage));
  else if (state.refreshStatusMessage !== "") {
    header.push(
      theme.fg(state.refreshStatusSuccess ? "success" : "dim", state.refreshStatusMessage),
    );
  }

  const lines = header.map((line) => truncateToWidth(line, safeWidth, "…"));
  lines.push(...searchLines);
  lines.push(
    `${padPane(
      state.paneFocus === "providers"
        ? theme.bold(theme.fg("accent", "providers"))
        : theme.fg("muted", "providers"),
      providerWidth,
    )}${theme.fg("borderAccent", "│")}  ${padPane(
      state.paneFocus === "models"
        ? theme.bold(theme.fg("accent", "models"))
        : theme.fg("muted", "models"),
      modelWidth,
    )}`,
  );

  const bodyRow = lines.length;
  const providers = renderProviderLines(providerWidth, state);
  const models = renderModelLines(modelWidth, state);
  const bodyRows = Math.max(providers.length, models.length, 1);
  for (let index = 0; index < bodyRows; index += 1) {
    lines.push(
      `${padPane(providers[index] ?? "", providerWidth)}${theme.fg("borderAccent", "│")}  ${padPane(models[index] ?? "", modelWidth)}`,
    );
  }
  publishWideRegions(
    context,
    bodyRow,
    providerWidth,
    modelWidth,
    providers.length,
    models.length,
    state,
    actions,
  );

  const detail = selectedModelDetail(modelWidth, state);
  if (detail.length > 0) {
    lines.push("─".repeat(Math.max(1, safeWidth)));
    lines.push(...detail.map((line) => truncateToWidth(line, safeWidth, "…")));
  }
  lines.push(
    theme.fg(
      "dim",
      truncateToWidth(
        state.paneFocus === "providers"
          ? "tab/right/click focus models · enter/click open provider · esc close"
          : "tab/left/click focus providers · enter/click select · esc close",
        safeWidth,
        "…",
      ),
    ),
  );
  return lines;
}

function renderProviderLines(width: number, state: ModelSelectorWorkspaceState): string[] {
  const providers = getProviderItems(state.allModels);
  return providers.map((provider, index) => {
    const selected = index === state.providerIndex;
    const label = provider.id === undefined ? "all providers" : provider.id;
    const count = `${provider.count} model${provider.count === 1 ? "" : "s"}`;
    const marker = selected ? "→ " : "  ";
    const current =
      provider.id !== undefined && provider.id === state.currentModel?.provider ? " ✓" : "";
    const text = `${marker}${label}  ${count}${current}`;
    return selected
      ? theme.bold(theme.fg("accent", truncateToWidth(text, width, "…")))
      : truncateToWidth(text, width, "…");
  });
}

function renderModelLines(width: number, state: ModelSelectorWorkspaceState): string[] {
  const maxVisible = MODEL_LIST_ROW_BUDGET;
  const startIndex = Math.max(
    0,
    Math.min(
      state.selectedIndex - Math.floor(maxVisible / 2),
      state.filteredModels.length - maxVisible,
    ),
  );
  const endIndex = Math.min(startIndex + maxVisible, state.filteredModels.length);
  const lines: string[] = [];
  for (let index = startIndex; index < endIndex; index += 1) {
    const item = state.filteredModels[index];
    if (item === undefined) continue;
    const selected = index === state.selectedIndex;
    const marker = selected ? "→ " : "  ";
    const name = item.model.name || item.id;
    const modelText = `${marker}${providerIcon(item.provider)} ${name}`;
    const providerText = theme.fg("muted", `[${item.provider}]`);
    const check = modelsAreEqual(state.currentModel, item.model) ? theme.fg("success", " ✓") : "";
    const fastMarker = fastModelMarker(item.model);
    const line = `${selected ? theme.bold(theme.fg("accent", modelText)) : modelText}${fastMarker} ${providerText}${check}`;
    lines.push(truncateToWidth(line, width, "…"));
  }
  if (startIndex > 0 || endIndex < state.filteredModels.length) {
    lines.push(theme.fg("muted", `  (${state.selectedIndex + 1}/${state.filteredModels.length})`));
  }
  if (lines.length === 0) {
    lines.push(
      theme.fg(
        "muted",
        state.searchText === "" ? "  no models" : `  no models matching "${state.searchText}"`,
      ),
    );
  }
  return lines;
}

function selectedModelDetail(width: number, state: ModelSelectorWorkspaceState): string[] {
  const selected = state.filteredModels[state.selectedIndex];
  if (selected === undefined) return [];
  const capabilities = [
    selected.model.reasoning ? "reasoning" : "text",
    ...(selected.model.input?.includes("image") ? ["vision"] : []),
  ];
  const detail = `${selected.provider}/${selected.id} · ${capabilities.join(" · ")}`;
  const lines = [
    theme.bold(theme.fg("accent", `${providerIcon(selected.provider)} ${selected.model.name}`)),
    ...wrapTextWithAnsi(theme.fg("muted", detail), Math.max(1, width)),
  ];
  const pricingNotice = fastModelPricingNotice(selected.model);
  if (pricingNotice !== undefined) lines.push(pricingNotice);
  return lines;
}

function publishWideRegions(
  context: RenderContext | undefined,
  bodyRow: number,
  providerWidth: number,
  modelWidth: number,
  providerRows: number,
  modelRows: number,
  state: ModelSelectorWorkspaceState,
  actions: ModelSelectorWorkspaceActions,
): void {
  if (context === undefined) return;
  const bodyContext = context.offset(bodyRow, 0);
  const providers = getProviderItems(state.allModels);
  for (let index = 0; index < providerRows; index += 1) {
    const provider = providers[index];
    if (provider === undefined) continue;
    bodyContext.publish({
      id: `model-provider-${provider.id ?? "all"}`,
      column: 0,
      row: index,
      width: providerWidth,
      height: 1,
      activateOnRelease: true,
      handlePointer: (intent) => {
        if (intent.kind === "dismiss") {
          actions.dismiss();
          return;
        }
        if (intent.kind === "scroll") {
          actions.setPaneFocus("providers");
          actions.moveProvider(intent.delta);
        }
        if (intent.kind === "hover" || intent.kind === "activate") {
          actions.setPaneFocus(intent.kind === "activate" ? "models" : "providers");
          actions.selectProvider(index, provider.id);
        }
      },
    });
  }
  const maxVisible = MODEL_LIST_ROW_BUDGET;
  const startIndex = Math.max(
    0,
    Math.min(
      state.selectedIndex - Math.floor(maxVisible / 2),
      state.filteredModels.length - maxVisible,
    ),
  );
  for (let offset = 0; offset < modelRows; offset += 1) {
    const model = state.filteredModels[startIndex + offset];
    if (model === undefined) continue;
    bodyContext.publish({
      id: `model-option-${model.provider}/${model.id}`,
      column: providerWidth + MODEL_PANE_GUTTER,
      row: offset,
      width: modelWidth,
      height: 1,
      activateOnRelease: true,
      handlePointer: (intent) => {
        if (intent.kind === "dismiss") {
          actions.dismiss();
          return;
        }
        if (intent.kind === "scroll") {
          actions.setPaneFocus("models");
          actions.moveModel(intent.delta);
        }
        if (intent.kind === "hover" || intent.kind === "activate") {
          actions.setPaneFocus("models");
          actions.selectModel(startIndex + offset);
          if (intent.kind === "activate") actions.activateModel(model.model);
        }
      },
    });
  }
}
