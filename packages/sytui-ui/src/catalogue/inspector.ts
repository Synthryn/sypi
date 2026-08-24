import type { CatalogueComponent } from "../component-types.ts";
import {
  View as NativeView,
  type UICommonProps,
  type UIChild,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { cells, fraction, mergeLayout } from "../component-helpers.ts";
import { cleanProps, scopedNodeId, scopedView } from "../component-utils.ts";
import { Text } from "../controls.ts";
import { boundedColumns, responsiveMode } from "./shell-policy.ts";
import { withResponsiveColumns } from "../responsive.ts";

const MAX_ITEMS = 2_048;
const MAX_SECTIONS = 256;
const MAX_DEPTH = 8;
const MAX_LABEL_LENGTH = 128;
const MAX_VALUE_LENGTH = 512;
const MAX_DESCRIPTION_LENGTH = 512;
const DEFAULT_REDACTED_LABEL = "[redacted]";

export const MAX_INSPECTOR_ITEMS = MAX_ITEMS;
export const MAX_INSPECTOR_SECTIONS = MAX_SECTIONS;
export const MAX_INSPECTOR_DEPTH = MAX_DEPTH;
export const MAX_INSPECTOR_LABEL_LENGTH = MAX_LABEL_LENGTH;
export const MAX_INSPECTOR_VALUE_LENGTH = MAX_VALUE_LENGTH;
export const MAX_INSPECTOR_DESCRIPTION_LENGTH = MAX_DESCRIPTION_LENGTH;

export type InspectorValue = string | number | bigint | boolean | null;

export type InspectorSensitiveValuePolicy = "redact" | "mask" | "show";

export interface InspectorItem {
  readonly id: UIKey;
  readonly label: string;
  readonly value?: InspectorValue;
  readonly description?: string;
  readonly sensitive?: boolean;
  /** Essential values are prioritized within the bounded admission window. */
  readonly essential?: boolean;
}

export interface InspectorSection {
  readonly id: UIKey;
  readonly label: string;
  readonly items?: readonly InspectorItem[];
  readonly sections?: readonly InspectorSection[];
  readonly description?: string;
  readonly expanded?: boolean;
}

export interface InspectorProps extends UICommonProps {
  readonly items?: readonly InspectorItem[];
  readonly sections?: readonly InspectorSection[];
  readonly label?: string;
  readonly columns?: number;
  readonly emptyLabel?: string;
  readonly maxItems?: number;
  readonly maxSections?: number;
  readonly maxDepth?: number;
  readonly sensitiveValuePolicy?: InspectorSensitiveValuePolicy;
  readonly redactedLabel?: string;
}

/** A read-only property inspector with safe values and structural narrow mode. */
export const Inspector: CatalogueComponent<InspectorProps> = (props: InspectorProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Inspector(resolvedProps));
  }
  const {
    children,
    items = [],
    sections = [],
    label = "inspector",
    columns,
    emptyLabel = "no properties",
    maxItems = MAX_ITEMS,
    maxSections = MAX_SECTIONS,
    maxDepth = MAX_DEPTH,
    sensitiveValuePolicy = "redact",
    redactedLabel = DEFAULT_REDACTED_LABEL,
    ...rest
  } = props;
  const safeLabel = boundText(label, MAX_LABEL_LENGTH);
  const safeEmptyLabel = boundText(emptyLabel, MAX_VALUE_LENGTH);
  const limits = {
    items: boundedCount(maxItems, MAX_ITEMS),
    sections: boundedCount(maxSections, MAX_SECTIONS),
    depth: boundedCount(maxDepth, MAX_DEPTH),
  };
  const budget: RenderBudget = { items: 0, sections: 0 };
  const safeColumns = boundedColumns(columns);
  const mode = responsiveMode(safeColumns);
  const renderOptions: RenderOptions = {
    mode,
    columns: safeColumns,
    limits,
    sensitiveValuePolicy,
    redactedLabel: boundText(redactedLabel, MAX_VALUE_LENGTH),
    ownerId: rest.id,
  };
  const renderedItems = renderItems(items, renderOptions, budget, rest.id);
  const renderedSections = renderSections(
    sections,
    renderOptions,
    budget,
    0,
    new Set<InspectorSection>(),
    rest.id,
  );
  const content = [...renderedItems, ...renderedSections];
  if (content.length === 0) content.push(Text({ text: safeEmptyLabel, tone: "muted" }));
  if (children !== undefined) content.push(childrenToElement(children));
  return NativeView(
    cleanProps({
      ...rest,
      label: safeLabel,
      children: content,
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: inspectorSemantics(rest.semantics, safeLabel, budget.items, budget.sections),
    }),
  );
};

interface RenderLimits {
  readonly items: number;
  readonly sections: number;
  readonly depth: number;
}

interface RenderBudget {
  items: number;
  sections: number;
}

interface RenderOptions {
  readonly mode: "wide" | "narrow";
  readonly columns: number;
  readonly limits: RenderLimits;
  readonly sensitiveValuePolicy: InspectorSensitiveValuePolicy;
  readonly redactedLabel: string;
  readonly ownerId: UIKey | undefined;
}

function renderItems(
  items: readonly InspectorItem[],
  options: RenderOptions,
  budget: RenderBudget,
  ownerId: UIKey | undefined,
): UIElement[] {
  const remaining = options.limits.items - budget.items;
  if (remaining <= 0) return [];

  // Admit only a bounded prefix. The two small buckets preserve essential
  // ordering without materializing or walking an untrusted collection.
  const admissionCount = boundedArrayLength(items, remaining);
  const essential: InspectorItem[] = [];
  const ordinary: InspectorItem[] = [];
  for (let index = 0; index < admissionCount; index += 1) {
    const item = items[index];
    if (item.essential === true) essential.push(item);
    else ordinary.push(item);
  }
  const rendered: UIElement[] = [];
  for (const [index, item] of [...essential, ...ordinary].entries()) {
    if (budget.items >= options.limits.items) break;
    rendered.push(renderItem(item, options, 0, ownerId, index));
    budget.items += 1;
  }
  return rendered;
}

function renderSections(
  sections: readonly InspectorSection[],
  options: RenderOptions,
  budget: RenderBudget,
  depth: number,
  ancestors: ReadonlySet<InspectorSection>,
  ownerId: UIKey | undefined,
): UIElement[] {
  if (depth >= options.limits.depth) return [];
  const rendered: UIElement[] = [];
  // Scan a bounded prefix independently of the output budget so cycles do not
  // hide a later sibling that still fits in the section limit.
  const admissionCount = boundedArrayLength(sections, MAX_SECTIONS);
  for (let index = 0; index < admissionCount; index += 1) {
    if (budget.sections >= options.limits.sections) break;
    const section = sections[index];
    if (ancestors.has(section)) continue;
    budget.sections += 1;
    rendered.push(renderSection(section, options, budget, depth, ancestors, ownerId, index));
  }
  return rendered;
}

function renderSection(
  section: InspectorSection,
  options: RenderOptions,
  budget: RenderBudget,
  depth: number,
  ancestors: ReadonlySet<InspectorSection>,
  ownerId: UIKey | undefined,
  index: number,
): UIElement {
  const sectionLabel = boundText(section.label, MAX_LABEL_LENGTH);
  const sectionId = scopedNodeId(ownerId, "inspector-section", section.id, index);
  const sectionChildren: UIElement[] = [
    Text({ text: sectionLabel, tone: "accent" }),
    ...(section.description === undefined
      ? []
      : [Text({ text: boundText(section.description, MAX_DESCRIPTION_LENGTH), tone: "muted" })]),
  ];
  if (section.expanded !== false) {
    sectionChildren.push(...renderItems(section.items ?? [], options, budget, sectionId));
    const nextAncestors = new Set<InspectorSection>(ancestors);
    nextAncestors.add(section);
    sectionChildren.push(
      ...renderSections(
        section.sections ?? [],
        options,
        budget,
        depth + 1,
        nextAncestors,
        sectionId,
      ),
    );
  }
  return scopedView(
    cleanProps({
      label: sectionLabel,
      children: sectionChildren,
      style: mergeLayout(undefined, { direction: "column", overflow: "clip" }),
      semantics: {
        role: "region",
        name: sectionLabel,
        ...(section.description === undefined
          ? {}
          : { description: boundText(section.description, MAX_DESCRIPTION_LENGTH) }),
        value:
          section.expanded === false ? "collapsed" : `${String(sectionChildren.length)} entries`,
      },
    }),
    ownerId,
    "inspector-section",
    section.id,
    index,
  );
}

function renderItem(
  item: InspectorItem,
  options: RenderOptions,
  depth: number,
  ownerId: UIKey | undefined,
  index: number,
): UIElement {
  const label = boundText(item.label, MAX_LABEL_LENGTH);
  const value = displayValue(item, options);
  const description =
    item.description === undefined
      ? undefined
      : boundText(item.description, MAX_DESCRIPTION_LENGTH);
  const visualLabel = `${"  ".repeat(Math.min(depth, MAX_DEPTH))}${label}`;
  const labelText = Text({ text: boundText(visualLabel, MAX_LABEL_LENGTH) });
  const valueText = Text({
    text: value,
    style: {
      layout: {
        ...(options.mode === "wide" ? { width: fraction(1) } : {}),
        overflow: "clip",
      },
    },
  });
  const rowChildren =
    options.mode === "wide"
      ? [
          Text({
            text: boundText(visualLabel, MAX_LABEL_LENGTH),
            style: { layout: { width: cells(labelColumns(options.columns)) } },
          }),
          valueText,
        ]
      : [labelText, valueText];
  const descriptionText =
    description === undefined ? undefined : Text({ text: description, tone: "muted" });
  return scopedView(
    cleanProps({
      label,
      children: [
        NativeView(
          cleanProps({
            children: rowChildren,
            style: mergeLayout(undefined, {
              direction: options.mode === "wide" ? "row" : "column",
              overflow: "clip",
            }),
          }),
        ),
        ...(descriptionText === undefined ? [] : [descriptionText]),
      ],
      style: mergeLayout(undefined, { direction: "column", overflow: "clip" }),
      semantics: itemSemantics(item, label, value, description),
    }),
    ownerId,
    "inspector-item",
    item.id,
    index,
  );
}

function itemSemantics(
  item: InspectorItem,
  label: string,
  value: string,
  description: string | undefined,
): UISemantics {
  return {
    role: "listitem",
    name: label,
    value,
    ...(description === undefined ? {} : { description }),
    ...(item.sensitive === true ? { sensitive: true } : {}),
  };
}

function displayValue(item: InspectorItem, options: RenderOptions): string {
  const source = item.value === undefined ? "not set" : String(item.value);
  if (item.sensitive !== true || options.sensitiveValuePolicy === "show") {
    return boundText(source, MAX_VALUE_LENGTH);
  }
  if (options.sensitiveValuePolicy === "mask")
    return "*".repeat(Math.min(8, Math.max(4, source.length)));
  return options.redactedLabel;
}

function inspectorSemantics(
  source: UISemantics | undefined,
  label: string,
  itemCount: number,
  sectionCount: number,
): UISemantics {
  const empty = itemCount === 0 && sectionCount === 0;
  return {
    ...source,
    role: "list",
    name: source?.name ?? label,
    value: source?.value ?? (empty ? "no properties" : `${String(itemCount)} properties`),
  };
}

function boundedArrayLength(values: readonly unknown[], limit: number): number {
  const length = values.length;
  if (!Number.isSafeInteger(length) || length <= 0) return 0;
  return Math.min(length, Math.max(0, limit));
}

function labelColumns(columns: number): number {
  return Math.max(8, Math.min(32, Math.floor(columns * 0.35)));
}

function boundedCount(value: number, maximum: number): number {
  return Number.isSafeInteger(value) ? Math.min(maximum, Math.max(1, value)) : 1;
}

function boundText(value: string, maximum: number): string {
  const characters: string[] = [];
  let truncated = false;
  for (const character of value) {
    if (isControlCharacter(character)) continue;
    if (characters.length >= maximum) {
      truncated = true;
      break;
    }
    characters.push(character);
  }
  const normalized = characters.join("");
  if (!truncated) return normalized;
  if (maximum <= 1) return normalized.slice(0, maximum);
  return `${normalized.slice(0, maximum - 1)}…`;
}

function isControlCharacter(value: string): boolean {
  const codePoint = value.codePointAt(0) ?? 0;
  return codePoint <= 0x1f || codePoint === 0x7f;
}

function childrenToElement(value: UIChild): UIElement {
  return NativeView(cleanProps({ children: value, style: { layout: { overflow: "clip" } } }));
}
