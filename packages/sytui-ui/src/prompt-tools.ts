import type {
  PromptCompletionController,
  PromptCompletionItem,
  PromptHistoryController,
  PromptHistoryEntry,
} from "@sytui/controllers";
import { truncateToCells } from "@sytui/core";
import {
  View as NativeView,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UIStyle,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { actionBindings, cleanProps, scopedView } from "./component-utils.ts";
import { Text } from "./controls.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_PROMPT_TOOLS_COLUMNS = 80;
export const MAX_PROMPT_TOOLS_COLUMNS = 32_768;
export const MAX_PROMPT_TOOLS_ITEMS = 512;
export const MAX_PROMPT_TOOLS_LABEL_LENGTH = 4_096;

export interface PromptCompletionProps extends UICommonProps {
  readonly label?: string;
  readonly items?: readonly PromptCompletionItem[];
  readonly controller?: PromptCompletionController;
  readonly open?: boolean;
  readonly loading?: boolean;
  readonly error?: string;
  readonly emptyLabel?: string;
  readonly selectCommandId?: string;
  readonly acceptCommandId?: string;
  readonly closeCommandId?: string;
  readonly columns?: number;
  readonly maxVisibleItems?: number;
}

export interface PromptHistoryProps extends UICommonProps {
  readonly label?: string;
  readonly entries?: readonly PromptHistoryEntry[];
  readonly controller?: PromptHistoryController;
  readonly open?: boolean;
  readonly emptyLabel?: string;
  readonly selectCommandId?: string;
  readonly acceptCommandId?: string;
  readonly closeCommandId?: string;
  readonly columns?: number;
  readonly maxVisibleItems?: number;
}

export interface PromptToolsProps extends UICommonProps {
  readonly completion?: PromptCompletionProps;
  readonly history?: PromptHistoryProps;
}

/** A compact, bounded completion list for a prompt editor. */
export const PromptCompletion: CatalogueComponent<PromptCompletionProps> = (
  props: PromptCompletionProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => PromptCompletion(resolvedProps));
  }
  const {
    children,
    className,
    label: sourceLabel = "prompt completions",
    items: sourceItems = [],
    controller,
    open: sourceOpen,
    loading: sourceLoading = false,
    error: sourceError,
    emptyLabel = "no completions",
    selectCommandId = "prompt.completion.select",
    acceptCommandId = "prompt.completion.accept",
    closeCommandId = "prompt.completion.close",
    columns,
    maxVisibleItems,
    bindings,
    style,
    semantics,
    ...rest
  } = props;
  const snapshot = controller?.snapshot;
  const items = boundedItems(snapshot?.items ?? sourceItems);
  const open = sourceOpen ?? snapshot?.open ?? items.length > 0;
  const loading = sourceLoading || (snapshot?.loading ?? false);
  const error = sourceError ?? snapshot?.error;
  const activeIndex = snapshot?.activeIndex ?? firstIndex(items);
  const visibleItems = items.slice(0, boundedVisibleItems(maxVisibleItems));
  const disabled = style?.interaction?.disabled === true;
  const safeLabel = boundedText(sourceLabel, "prompt completions");
  const safeColumns = boundedColumns(columns);
  if (!open) {
    return NativeView(
      cleanProps({
        ...rest,
        className,
        id: props.id,
        children: undefined,
        label: safeLabel,
        style: closedStyle(style),
        semantics: withRole(withValue(semantics, "closed"), "listbox", safeLabel),
        bindings: disableBindings(bindings),
      }),
    );
  }
  const body = completionBody({
    activeIndex,
    acceptCommandId,
    columns: safeColumns,
    emptyLabel,
    error,
    items: visibleItems,
    loading,
    ownerId: props.id,
    selectCommandId,
  });
  const content = children === undefined ? body : [...body, children];
  const defaultBindings = completionSurfaceBindings(closeCommandId, safeLabel, disabled);
  return NativeView(
    cleanProps({
      ...rest,
      className,
      id: props.id,
      children: content,
      label: safeLabel,
      style: mergeInteraction(
        mergeLayout(style, { direction: "column", width: fraction(1), overflow: "clip" }),
        { disabled, focusable: false },
      ),
      semantics: withRole(
        withValue(
          {
            ...semantics,
            state: { ...semantics?.state, disabled, expanded: true },
          },
          loading ? "loading" : (error ?? `${String(visibleItems.length)} completions`),
        ),
        "listbox",
        safeLabel,
      ),
      bindings: bindings ?? defaultBindings,
    }),
  );
};

/** A keyboard- and pointer-navigable prompt history surface. */
export const PromptHistory: CatalogueComponent<PromptHistoryProps> = (
  props: PromptHistoryProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => PromptHistory(resolvedProps));
  }
  const {
    children,
    className,
    label: sourceLabel = "prompt history",
    entries: sourceEntries = [],
    controller,
    open: sourceOpen,
    emptyLabel = "no prompt history",
    selectCommandId = "prompt.history.select",
    acceptCommandId = "prompt.history.accept",
    closeCommandId = "prompt.history.close",
    columns,
    maxVisibleItems,
    bindings,
    style,
    semantics,
    ...rest
  } = props;
  const snapshot = controller?.snapshot;
  const entries = boundedEntries(snapshot?.entries ?? sourceEntries);
  const open = sourceOpen ?? snapshot?.open ?? entries.length > 0;
  const activeIndex = snapshot?.activeIndex ?? firstIndex(entries);
  const visibleEntries = entries.slice(0, boundedVisibleItems(maxVisibleItems));
  const disabled = style?.interaction?.disabled === true;
  const safeLabel = boundedText(sourceLabel, "prompt history");
  const safeColumns = boundedColumns(columns);
  if (!open) {
    return NativeView(
      cleanProps({
        ...rest,
        className,
        id: props.id,
        children: undefined,
        label: safeLabel,
        style: closedStyle(style),
        semantics: withRole(withValue(semantics, "closed"), "list", safeLabel),
        bindings: disableBindings(bindings),
      }),
    );
  }
  const body =
    visibleEntries.length === 0
      ? [Text({ text: boundedText(emptyLabel, "no prompt history"), tone: "muted" })]
      : visibleEntries.map((entry, index) =>
          historyItem({
            active: index === activeIndex,
            columns: safeColumns,
            entry,
            index,
            ownerId: props.id,
            selectCommandId,
            acceptCommandId,
          }),
        );
  const content = children === undefined ? body : [...body, children];
  const defaultBindings = completionSurfaceBindings(closeCommandId, safeLabel, disabled);
  return NativeView(
    cleanProps({
      ...rest,
      className,
      id: props.id,
      children: content,
      label: safeLabel,
      style: mergeInteraction(
        mergeLayout(style, { direction: "column", width: fraction(1), overflow: "clip" }),
        { disabled, focusable: false },
      ),
      semantics: withRole(
        withValue(
          {
            ...semantics,
            state: { ...semantics?.state, disabled, expanded: true },
          },
          `${String(visibleEntries.length)} history entries`,
        ),
        "list",
        safeLabel,
      ),
      bindings: bindings ?? defaultBindings,
    }),
  );
};

/** Composes completion and history surfaces without owning the prompt editor. */
export const PromptTools: CatalogueComponent<PromptToolsProps> = (
  props: PromptToolsProps,
): UIElement => {
  const { children, completion, history, ...rest } = props;
  const content: UIElement[] = [];
  if (completion !== undefined) content.push(PromptCompletion(completion));
  if (history !== undefined) content.push(PromptHistory(history));
  if (children !== undefined) content.push(...flattenChildren(children));
  return NativeView(
    cleanProps({
      ...rest,
      children: content,
      label: rest.semantics?.name ?? "prompt tools",
      style: mergeLayout(rest.style, { direction: "column", width: fraction(1), overflow: "clip" }),
      semantics: withRole(rest.semantics, "region", rest.semantics?.name ?? "prompt tools"),
    }),
  );
};

interface CompletionItemOptions {
  readonly active: boolean;
  readonly columns: number;
  readonly id: string;
  readonly index: number;
  readonly item: PromptCompletionItem;
  readonly ownerId: UIKey | undefined;
  readonly selectCommandId: string;
  readonly acceptCommandId: string;
}

function completionItem(options: CompletionItemOptions): UIElement {
  const label = boundedText(options.item.label, "completion");
  const detail =
    options.item.detail === undefined ? "" : ` ${boundedText(options.item.detail, "")}`;
  const text = truncateToCells(`${options.active ? ">" : " "} ${label}${detail}`, options.columns);
  const disabled = options.item.disabled === true;
  const bindings = itemBindings(
    options.id,
    label,
    disabled,
    options.selectCommandId,
    options.acceptCommandId,
    options.active,
    "completion",
  );
  return scopedView(
    cleanProps({
      children: Text({ text, label }),
      className: options.active ? "selected:bg-selection" : undefined,
      style: mergeInteraction(
        mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
        { disabled, focusable: options.active && !disabled },
      ),
      semantics: withRole(
        {
          state: { selected: options.active, disabled },
          value: options.item.detail ?? options.item.label,
        },
        "option",
        label,
      ),
      bindings,
    }),
    options.ownerId,
    "prompt-completion",
    options.item.id,
    options.index,
  );
}

interface HistoryItemOptions {
  readonly active: boolean;
  readonly columns: number;
  readonly entry: PromptHistoryEntry;
  readonly index: number;
  readonly ownerId: UIKey | undefined;
  readonly selectCommandId: string;
  readonly acceptCommandId: string;
}

function historyItem(options: HistoryItemOptions): UIElement {
  const label = boundedText(options.entry.value, "history entry");
  const text = truncateToCells(`${options.active ? ">" : " "} ${label}`, options.columns);
  const bindings = itemBindings(
    options.entry.id,
    label,
    false,
    options.selectCommandId,
    options.acceptCommandId,
    options.active,
    "history",
  );
  return scopedView(
    cleanProps({
      children: Text({ text, label }),
      className: options.active ? "selected:bg-selection" : undefined,
      style: mergeInteraction(
        mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
        { disabled: false, focusable: options.active },
      ),
      semantics: withRole(
        { state: { selected: options.active }, value: options.entry.value },
        "listitem",
        label,
      ),
      bindings,
    }),
    options.ownerId,
    "prompt-history",
    options.entry.id,
    options.index,
  );
}

function itemBindings(
  actionId: UIKey,
  label: string,
  disabled: boolean,
  selectCommandId: string,
  acceptCommandId: string,
  active: boolean,
  kind: "completion" | "history",
): readonly UIActionBinding[] {
  const bindings: UIActionBinding[] = [
    createActionBinding({
      actionId,
      commandId: selectCommandId,
      title: `select ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
    }),
  ];
  if (active) {
    bindings.push(
      ...actionBindings(acceptCommandId, `accept ${kind}`, disabled, ["Enter", " "]),
      createActionBinding({
        commandId: `prompt.${kind}.previous`,
        title: `previous ${kind}`,
        disabled,
        keyboardRoutes: Object.freeze([{ keys: Object.freeze(["ArrowUp"]) }]),
        pointerRoutes: Object.freeze([]),
      }),
      createActionBinding({
        commandId: `prompt.${kind}.next`,
        title: `next ${kind}`,
        disabled,
        keyboardRoutes: Object.freeze([{ keys: Object.freeze(["ArrowDown"]) }]),
        pointerRoutes: Object.freeze([]),
      }),
      createActionBinding({
        commandId: `prompt.${kind}.close`,
        title: `close ${kind}`,
        disabled,
        keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
        pointerRoutes: Object.freeze([{ gesture: "context", button: "secondary" }]),
      }),
    );
  }
  return Object.freeze(bindings);
}

function completionSurfaceBindings(
  closeCommandId: string,
  label: string,
  disabled: boolean,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId: closeCommandId,
      title: `close ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "context", button: "secondary" }]),
    }),
    createActionBinding({
      commandId: "prompt.tools.scroll",
      title: `scroll ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([{ gesture: "scroll", button: null }]),
    }),
  ]);
}

interface CompletionBodyOptions {
  readonly activeIndex: number;
  readonly acceptCommandId: string;
  readonly columns: number;
  readonly emptyLabel: string;
  readonly error: string | undefined;
  readonly items: readonly PromptCompletionItem[];
  readonly loading: boolean;
  readonly ownerId: UIKey | undefined;
  readonly selectCommandId: string;
}

function completionBody(options: CompletionBodyOptions): readonly UIElement[] {
  if (options.loading) return [Text({ text: "loading...", tone: "muted" })];
  if (options.error !== undefined) {
    return [Text({ text: boundedText(options.error, "completion unavailable"), tone: "danger" })];
  }
  if (options.items.length === 0) {
    return [Text({ text: boundedText(options.emptyLabel, "no completions"), tone: "muted" })];
  }
  return options.items.map((item, index) =>
    completionItem({
      active: index === options.activeIndex,
      columns: options.columns,
      id: item.id,
      index,
      item,
      ownerId: options.ownerId,
      selectCommandId: options.selectCommandId,
      acceptCommandId: options.acceptCommandId,
    }),
  );
}

function boundedItems(items: readonly PromptCompletionItem[]): readonly PromptCompletionItem[] {
  return Object.freeze(items.slice(0, MAX_PROMPT_TOOLS_ITEMS));
}

function boundedEntries(entries: readonly PromptHistoryEntry[]): readonly PromptHistoryEntry[] {
  return Object.freeze(entries.slice(0, MAX_PROMPT_TOOLS_ITEMS));
}

function boundedVisibleItems(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return MAX_PROMPT_TOOLS_ITEMS;
  return Math.max(1, Math.min(MAX_PROMPT_TOOLS_ITEMS, value));
}

function boundedColumns(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_PROMPT_TOOLS_COLUMNS;
  return Math.max(1, Math.min(MAX_PROMPT_TOOLS_COLUMNS, value));
}

function boundedText(value: string, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return normalized.length <= MAX_PROMPT_TOOLS_LABEL_LENGTH
    ? normalized
    : normalized.slice(0, MAX_PROMPT_TOOLS_LABEL_LENGTH);
}

function firstIndex(values: readonly unknown[]): number {
  return values.length === 0 ? -1 : 0;
}

function closedStyle(style: UIStyle | undefined): UIStyle {
  return {
    ...style,
    layout: {
      direction: "column",
      width: { kind: "cells", value: 0 },
      height: { kind: "cells", value: 0 },
      overflow: "clip",
    },
    interaction: { ...style?.interaction, disabled: true, focusable: false, pointerEvents: "none" },
  };
}

function flattenChildren(children: unknown): UIElement[] {
  if (children === undefined || children === null || typeof children === "boolean") return [];
  if (Array.isArray(children)) {
    const values: readonly unknown[] = children;
    return values.flatMap((child) => flattenChildren(child));
  }
  if (isUIElement(children)) return [children];
  if (typeof children === "string") return [Text({ text: children })];
  if (typeof children === "number") return [Text({ text: children.toString() })];
  if (typeof children === "bigint") return [Text({ text: children.toString() })];
  return [];
}

function isUIElement(value: unknown): value is UIElement {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as {
    readonly kind?: unknown;
    readonly key?: unknown;
    readonly children?: unknown;
    readonly props?: unknown;
  };
  return (
    typeof record.kind === "string" &&
    (typeof record.key === "string" || record.key === null) &&
    Array.isArray(record.children) &&
    typeof record.props === "object" &&
    record.props !== null
  );
}
