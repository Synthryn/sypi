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
const MAX_COMMAND_PALETTE_TEXT_LENGTH = 4_096;
const MAX_COMMAND_PALETTE_KEYWORDS = 64;

export interface CommandPaletteItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  readonly keywords?: readonly string[];
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export type CommandPaletteStatus = "ready" | "loading" | "error";

export interface CommandPaletteProps extends UICommonProps {
  readonly items: readonly CommandPaletteItem[];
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

/** A controlled palette with built-in bounded search and explicit async states. */
export const CommandPalette: CatalogueComponent<CommandPaletteProps> = (
  props: CommandPaletteProps,
): UIElement => {
  const {
    children,
    items,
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
  const queryControllerValue = queryController?.snapshot.value;
  const effectiveQuery = queryControllerValue ?? query;
  const boundedQuery = normalizeQuery(effectiveQuery);
  const visibleItems = filterCommandPaletteItems(items, boundedQuery, maxResults);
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
  ].filter((field): field is string => field !== undefined);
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
  const candidate = normalizeSearchText(source);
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
