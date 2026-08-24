import {
  formatCommandConflict,
  MAX_INTERACTION_BINDINGS,
  type CommandContext,
  type CommandKeymapInspection,
  type CommandConflictDiagnostic,
  type CommandRegistry,
} from "@sytui/core";
import type { UICommonProps, UIElement, UIKey } from "@sytui/jsx";
import type { CatalogueComponent } from "../component-types.ts";
import type { ListController, TextInputController } from "@sytui/controllers";
import { Input } from "../controls.ts";
import { EmptyState, FailureState, LoadingState } from "../states.ts";
import { Stack } from "../layout.ts";
import { List, type ListProps } from "../list.ts";
import { Popover } from "../overlays.ts";
import { withRelationships, withRole } from "../component-helpers.ts";
import { sameKey } from "../component-utils.ts";
import { suffixedId } from "./shell-policy.ts";

/** Hard limits keep filtering work proportional to the caller's visible data. */
export const MAX_COMMAND_PALETTE_ITEMS = 4_096;
export const MAX_COMMAND_PALETTE_RESULTS = 256;
export const MAX_COMMAND_PALETTE_QUERY_LENGTH = 512;
export const MAX_COMMAND_PALETTE_QUERY_TOKENS = 32;
export const MAX_COMMAND_PALETTE_ROUTES = 8;
const MAX_COMMAND_PALETTE_TEXT_LENGTH = 4_096;
const MAX_COMMAND_PALETTE_KEYWORDS = 64;

export interface CommandPaletteItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  readonly keywords?: readonly string[];
  /** The inspectable keymap layer that owns this command. */
  readonly layer?: string;
  /** Display routes copied from the command inspection snapshot. */
  readonly keys?: readonly string[];
  /** Bounded conflict summaries copied from the command inspection snapshot. */
  readonly conflicts?: readonly string[];
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

/** The immutable command snapshot accepted by {@link CommandPalette}. */
export type CommandPaletteInspection = Pick<CommandKeymapInspection, "legend" | "truncated"> &
  Partial<Pick<CommandKeymapInspection, "layers" | "diagnostics">>;

export const MAX_COMMAND_PALETTE_CONFLICTS = 8;

export type CommandPaletteStatus = "ready" | "loading" | "error";

export interface CommandPaletteProps extends UICommonProps {
  /** Caller-owned entries remain visible when an inspection is supplied. */
  readonly items?: readonly CommandPaletteItem[];
  /** A snapshot from the same command registry that dispatches actions. */
  readonly inspection?: CommandPaletteInspection;
  /** Convenience source for a fresh snapshot; ignored when `inspection` is supplied. */
  readonly commandRegistry?: CommandRegistry;
  /** Optional context used once when deriving the registry snapshot. */
  readonly commandContext?: CommandContext;
  readonly label?: string;
  readonly description?: string;
  readonly open?: boolean;
  readonly query?: string;
  readonly placeholder?: string;
  readonly queryLabel?: string;
  readonly selectedId?: UIKey;
  readonly controller?: ListController;
  readonly queryController?: TextInputController;
  readonly emptyLabel?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
  readonly status?: CommandPaletteStatus;
  readonly maxResults?: number;
  readonly closeCommandId?: string;
  readonly dismissible?: boolean;
}

/**
 * Filters command entries by all query tokens and ranks the closest matches.
 * Labels, descriptions, keywords, and command IDs are searchable. The input
 * and output limits are deliberate so a palette cannot turn typing into an
 * unbounded render or sort operation.
 */
export function filterCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  query: string,
  maxResults = MAX_COMMAND_PALETTE_RESULTS,
): readonly CommandPaletteItem[] {
  const limit = boundedLimit(maxResults, MAX_COMMAND_PALETTE_RESULTS, MAX_COMMAND_PALETTE_RESULTS);
  const boundedItems = items.slice(0, MAX_COMMAND_PALETTE_ITEMS);
  const tokens = tokenize(query);
  if (tokens.length === 0) return boundedItems.slice(0, limit);

  const matches: Array<{
    readonly item: CommandPaletteItem;
    readonly score: number;
    readonly index: number;
  }> = [];
  for (let index = 0; index < boundedItems.length; index += 1) {
    const item = boundedItems[index];
    if (item === undefined) continue;
    const score = itemScore(item, tokens);
    if (score !== undefined) matches.push({ item, score, index });
  }
  matches.sort((left, right) => left.score - right.score || left.index - right.index);
  return matches.slice(0, limit).map((match) => match.item);
}

/**
 * Project one command inspection into palette entries without re-inspecting
 * the registry. The same snapshot supplies titles, layer membership, active
 * state, routes, and conflict diagnostics.
 */
export function commandPaletteItemsFromInspection(
  inspection: CommandPaletteInspection,
): readonly CommandPaletteItem[] {
  const layerByCommand = new Map<string, { readonly id: string; readonly disabled: boolean }>();
  const layers = inspection.layers ?? [];
  let remainingBindings = MAX_INTERACTION_BINDINGS;
  let remainingCommands = MAX_COMMAND_PALETTE_ITEMS;
  for (let layerIndex = 0; layerIndex < layers.length; layerIndex += 1) {
    if (layerIndex >= MAX_COMMAND_PALETTE_ITEMS || remainingCommands === 0) break;
    const layer = layers[layerIndex];
    if (layer === undefined) continue;

    // Build the disabled lookup once per layer. The previous per-command
    // scan made a large inspection quadratic in command/binding count.
    const disabledCommandIds = new Set<string>();
    const bindingLimit = Math.min(layer.bindings.length, remainingBindings);
    for (let bindingIndex = 0; bindingIndex < bindingLimit; bindingIndex += 1) {
      const binding = layer.bindings[bindingIndex];
      if (binding?.disabled) disabledCommandIds.add(binding.commandId);
    }
    remainingBindings -= bindingLimit;

    const commandLimit = Math.min(layer.commandIds.length, remainingCommands);
    for (let commandIndex = 0; commandIndex < commandLimit; commandIndex += 1) {
      const commandId = layer.commandIds[commandIndex];
      if (commandId === undefined) continue;
      const key = boundedText(commandId, MAX_COMMAND_PALETTE_TEXT_LENGTH, "command");
      if (!layerByCommand.has(key)) {
        layerByCommand.set(key, { id: layer.id, disabled: disabledCommandIds.has(commandId) });
      }
    }
    remainingCommands -= commandLimit;
  }
  const conflicts = conflictDescriptions(inspection.diagnostics ?? []);
  const items: CommandPaletteItem[] = [];
  for (const entry of inspection.legend.slice(0, MAX_COMMAND_PALETTE_ITEMS)) {
    const commandId = boundedText(entry.commandId, MAX_COMMAND_PALETTE_TEXT_LENGTH, "command");
    const layer = layerByCommand.get(commandId);
    const keys = entry.routes
      .slice(0, MAX_COMMAND_PALETTE_ROUTES)
      .map((route) => boundedText(route.display, MAX_COMMAND_PALETTE_TEXT_LENGTH, "unbound"));
    const entryConflicts = conflicts.get(commandId);
    const itemLayer = boundedText(
      entry.layer || layer?.id,
      MAX_COMMAND_PALETTE_TEXT_LENGTH,
      "default",
    );
    const description = paletteMetadataDescription(itemLayer, keys, entryConflicts);
    items.push({
      id: commandId,
      label: boundedText(entry.label, MAX_COMMAND_PALETTE_TEXT_LENGTH, "command"),
      ...(description === undefined ? {} : { description }),
      keywords: [commandId, itemLayer, ...keys],
      layer: itemLayer,
      keys,
      ...(entryConflicts === undefined ? {} : { conflicts: entryConflicts }),
      disabled: entry.disabled || entry.active === false || layer?.disabled === true,
      commandId,
    });
  }
  return Object.freeze(items);
}

function conflictDescriptions(
  diagnostics: readonly CommandConflictDiagnostic[],
): ReadonlyMap<string, readonly string[]> {
  const byCommand = new Map<string, string[]>();
  for (const diagnostic of diagnostics.slice(0, MAX_COMMAND_PALETTE_ITEMS)) {
    const summary = boundedText(
      formatCommandConflict(diagnostic),
      MAX_COMMAND_PALETTE_TEXT_LENGTH,
      "command conflict",
    );
    for (const commandId of [diagnostic.winner, diagnostic.loser]) {
      const key = boundedText(commandId, MAX_COMMAND_PALETTE_TEXT_LENGTH, "command");
      const current = byCommand.get(key);
      if (current === undefined) byCommand.set(key, [summary]);
      else if (current.length < MAX_COMMAND_PALETTE_CONFLICTS && !current.includes(summary))
        current.push(summary);
    }
  }
  return byCommand;
}

function paletteMetadataDescription(
  layer: string,
  keys: readonly string[],
  conflicts: readonly string[] | undefined,
): string | undefined {
  const metadata = [
    layer.length > 0 ? layer : undefined,
    keys.length > 0 ? keys.join(", ") : undefined,
    conflicts === undefined
      ? undefined
      : `${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"}`,
  ].filter((value): value is string => value !== undefined);
  return metadata.length === 0 ? undefined : metadata.join(" · ");
}

function mergeCommandPaletteItems(
  callerItems: readonly CommandPaletteItem[],
  inspectedItems: readonly CommandPaletteItem[],
): readonly CommandPaletteItem[] {
  const merged = callerItems.slice(0, MAX_COMMAND_PALETTE_ITEMS).map((item) => ({ ...item }));
  const indexById = new Map<string, number>();
  for (let index = 0; index < merged.length; index += 1) {
    const item = merged[index];
    if (item !== undefined && !indexById.has(String(item.id)))
      indexById.set(String(item.id), index);
  }
  for (const inspected of inspectedItems) {
    if (merged.length >= MAX_COMMAND_PALETTE_ITEMS) break;
    const key = String(inspected.id);
    const existingIndex = indexById.get(key);
    if (existingIndex === undefined) {
      indexById.set(key, merged.length);
      merged.push({ ...inspected });
      continue;
    }
    const existing = merged[existingIndex];
    if (existing === undefined) continue;
    merged[existingIndex] = {
      ...inspected,
      ...existing,
      description: existing.description ?? inspected.description,
      keywords: mergeStrings(existing.keywords, inspected.keywords),
      layer: existing.layer ?? inspected.layer,
      keys: existing.keys ?? inspected.keys,
      conflicts: mergeStrings(existing.conflicts, inspected.conflicts),
      disabled: existing.disabled === true || inspected.disabled === true,
      commandId: existing.commandId ?? inspected.commandId,
    };
  }
  return merged;
}

function mergeStrings(
  first: readonly string[] | undefined,
  second: readonly string[] | undefined,
): readonly string[] | undefined {
  if (first === undefined) return second;
  if (second === undefined) return first;
  const merged = [...first];
  for (const value of second) if (!merged.includes(value)) merged.push(value);
  return merged;
}

/** A controlled palette with built-in bounded search and explicit async states. */
export const CommandPalette: CatalogueComponent<CommandPaletteProps> = (
  props: CommandPaletteProps,
): UIElement => {
  const {
    children,
    items = [],
    inspection,
    commandRegistry,
    commandContext,
    label = "command palette",
    description = "search and run commands",
    open = false,
    query = "",
    placeholder = "type a command",
    queryLabel = "command search",
    selectedId,
    controller,
    queryController,
    emptyLabel = "no matching commands",
    loadingLabel = "loading commands",
    errorLabel = "unable to load commands",
    status = "ready",
    maxResults,
    closeCommandId = "command-palette.close",
    dismissible = true,
    id,
    ...rest
  } = props;
  // Resolve exactly one immutable source snapshot. In particular, do not call
  // inspect() separately for items, labels, or conflicts: predicates and
  // revisions must describe one render.
  const commandInspection = inspection ?? commandRegistry?.inspect(commandContext);
  const sourceItems =
    commandInspection === undefined ? [] : commandPaletteItemsFromInspection(commandInspection);
  const paletteItems = mergeCommandPaletteItems(items, sourceItems);
  const queryControllerValue = queryController?.snapshot.value;
  const effectiveQuery = queryControllerValue ?? query;
  const boundedQuery = normalizeQuery(effectiveQuery);
  const visibleItems = filterCommandPaletteItems(paletteItems, boundedQuery, maxResults);
  const listItems: ListProps["items"] = visibleItems.map((item) => ({
    id: item.id,
    label: item.label,
    description: item.description,
    disabled: item.disabled,
    selected: item.selected,
    commandId: item.commandId ?? "command-palette.execute",
  }));
  if (controller !== undefined && status === "ready") {
    reconcileController(controller, listItems);
  }
  const activeId = selectedId ?? controllerActiveId(controller, visibleItems);
  const queryId = suffixedId(id, "query");
  const resultId =
    status === "ready" && visibleItems.length > 0 ? suffixedId(id, "results") : undefined;
  const search = Input({
    id: queryId,
    label: queryLabel,
    value: boundedQuery,
    placeholder,
    controller:
      queryControllerValue === undefined || queryControllerValue === boundedQuery
        ? queryController
        : undefined,
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
    semantics: withRole(
      withRelationships(undefined, [resultId].filter(isDefined)),
      "textbox",
      queryLabel,
    ),
  });
  const result = paletteResult({
    status,
    visibleItems,
    listItems,
    listController: controller,
    selectedId: activeId,
    resultId,
    queryId,
    label,
    emptyLabel,
    loadingLabel,
    errorLabel,
  });
  const content = Stack({
    direction: "column",
    children: children === undefined ? [search, result] : [search, result, children],
    style: { layout: { overflow: "clip" } },
  });
  return Popover({
    ...rest,
    id,
    label,
    description,
    open,
    dismissible,
    closeCommandId,
    role: "dialog",
    layer: "modal",
    semantics: withRole(
      withRelationships(rest.semantics, [queryId, resultId].filter(isDefined)),
      "dialog",
      label,
    ),
    children: content,
  });
};

function paletteResult(options: {
  readonly status: CommandPaletteStatus;
  readonly visibleItems: readonly CommandPaletteItem[];
  readonly listItems: ListProps["items"];
  readonly listController: ListController | undefined;
  readonly selectedId: UIKey | undefined;
  readonly resultId: UIKey | undefined;
  readonly queryId: UIKey | undefined;
  readonly label: string;
  readonly emptyLabel: string;
  readonly loadingLabel: string;
  readonly errorLabel: string;
}): UIElement {
  const statusLabel = `${options.label} status`;
  switch (options.status) {
    case "loading":
      return LoadingState({ label: statusLabel, message: options.loadingLabel });
    case "error":
      return FailureState({ label: statusLabel, message: options.errorLabel });
    case "ready":
      if (options.visibleItems.length === 0) {
        return EmptyState({ label: statusLabel, message: options.emptyLabel });
      }
      return List({
        id: options.resultId,
        label: `${options.label} results`,
        items: options.listItems,
        selectedId: options.selectedId,
        controller: options.listController,
        scrollCommandId: "selection.scroll",
        emptyLabel: options.emptyLabel,
        style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
        semantics: withRole(
          withRelationships(undefined, [options.queryId].filter(isDefined)),
          "list",
          `${options.label} results`,
        ),
      });
  }
}

function controllerActiveId(
  controller: ListController | undefined,
  items: readonly CommandPaletteItem[],
): UIKey | undefined {
  const activeIndex = controller?.snapshot.activeIndex;
  if (activeIndex === undefined || activeIndex < 0 || controller === undefined) return undefined;
  const activeControllerItem = controller.snapshot.items[activeIndex];
  if (activeControllerItem === undefined) return undefined;
  return items.find((item) => sameKey(item.id, activeControllerItem.id))?.id;
}

function reconcileController(controller: ListController, items: ListProps["items"]): void {
  const snapshot = controller.snapshot;
  if (controllerItemsMatch(snapshot.items, items)) return;

  const activeId = snapshot.activeIndex < 0 ? undefined : snapshot.items[snapshot.activeIndex]?.id;
  const controllerItems = items.map((item) => ({
    id: String(item.id),
    label: item.label,
    ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
  }));
  const updated = controller.setItems(controllerItems);
  if (!updated.ok) return;

  const activeIndex = controllerItems.findIndex(
    (item) => item.id === activeId && item.disabled !== true,
  );
  const nextIndex =
    activeIndex >= 0 ? activeIndex : controllerItems.findIndex((item) => item.disabled !== true);
  if (nextIndex >= 0 && updated.value.activeIndex !== nextIndex) {
    controller.dispatch({ kind: "command", commandId: "selection.select", index: nextIndex });
  }
}

function controllerItemsMatch(
  current: readonly { readonly id: string; readonly label: string; readonly disabled?: boolean }[],
  items: ListProps["items"],
): boolean {
  if (current.length !== items.length) return false;
  for (let index = 0; index < items.length; index += 1) {
    const currentItem = current[index];
    const item = items[index];
    if (
      currentItem === undefined ||
      item === undefined ||
      currentItem.id !== String(item.id) ||
      currentItem.label !== item.label ||
      currentItem.disabled !== item.disabled
    ) {
      return false;
    }
  }
  return true;
}

function itemScore(item: CommandPaletteItem, tokens: readonly string[]): number | undefined {
  const fields = [
    item.label,
    item.description,
    item.commandId,
    ...(item.keywords ?? []).slice(0, MAX_COMMAND_PALETTE_KEYWORDS),
  ]
    .filter((field): field is string => field !== undefined)
    .map(normalizeSearchText);
  let total = 0;
  for (const token of tokens) {
    let best: number | undefined;
    for (const field of fields) {
      const score = fuzzyTokenScore(token, field);
      if (score !== undefined && (best === undefined || score < best)) best = score;
    }
    if (best === undefined) return undefined;
    total += best;
  }
  return total;
}

function fuzzyTokenScore(token: string, source: string): number | undefined {
  const candidate = source;
  if (token.length === 0 || candidate.length === 0) return undefined;
  if (candidate === token) return -100_000;
  const directIndex = candidate.indexOf(token);
  if (directIndex >= 0) {
    const boundaryBonus =
      directIndex === 0 || isBoundary(candidate[directIndex - 1] ?? "") ? -1_000 : 0;
    return boundaryBonus + directIndex * 2 + token.length - candidate.length / 10_000;
  }

  let tokenIndex = 0;
  let previousIndex = -1;
  let score = 10_000;
  for (let index = 0; index < candidate.length && tokenIndex < token.length; index += 1) {
    if (candidate[index] !== token[tokenIndex]) continue;
    const contiguous = previousIndex === index - 1;
    score -= contiguous ? 30 : 4;
    if (index === 0 || isBoundary(candidate[index - 1] ?? "")) score -= 12;
    score += index;
    previousIndex = index;
    tokenIndex += 1;
  }
  return tokenIndex === token.length ? score : undefined;
}

function tokenize(query: string): readonly string[] {
  return normalizeSearchText(query)
    .split(/[\s/]+/u)
    .filter((token) => token.length > 0)
    .slice(0, MAX_COMMAND_PALETTE_QUERY_TOKENS);
}

function normalizeQuery(value: string): string {
  return value.replace(/[\r\n]+/gu, " ").slice(0, MAX_COMMAND_PALETTE_QUERY_LENGTH);
}

function normalizeSearchText(value: string): string {
  return value.slice(0, MAX_COMMAND_PALETTE_TEXT_LENGTH).toLowerCase();
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value === undefined || value.trim().length === 0 ? fallback : value;
  return source.slice(0, maximum);
}

function isBoundary(value: string): boolean {
  return /[\s_\-.:(/]/u.test(value);
}

function boundedLimit(value: number, fallback: number, maximum: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(value)) return fallback;
  return Math.min(maximum, Math.max(1, value));
}

function isDefined<Value>(value: Value | undefined): value is Value {
  return value !== undefined;
}
