import {
  MAX_STRUCTURED_TOOL_PART_EXPANDED,
  structuredToolPartActionId,
  structuredToolPartActions,
  structuredToolPartsFromAgentStream,
  type AgentStreamEntry,
  type StructuredToolPart,
  type StructuredToolPartController,
} from "@sytui/controllers";
import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { cleanProps, scopedNodeId, scopedView } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { Button, Text } from "./controls.ts";
import { EmptyState } from "./states.ts";

export const DEFAULT_STRUCTURED_TOOL_PART_MATERIALIZED = 128;
export const MAX_STRUCTURED_TOOL_PART_RENDER_LENGTH = 16_384;
const MAX_STRUCTURED_TOOL_PART_PREVIEW_LENGTH = 512;

export interface StructuredToolPartsProps extends UICommonProps {
  readonly controller?: StructuredToolPartController;
  readonly parts?: readonly StructuredToolPart[];
  /** Existing AgentStream rows are projected lazily into stable tool parts. */
  readonly entries?: readonly AgentStreamEntry[];
  readonly label?: string;
  readonly maxMaterialized?: number;
  readonly offset?: number;
  readonly followTail?: boolean;
  readonly emptyLabel?: string;
}

/**
 * Bounded tool-call details with keyboard/pointer-equivalent actions. The
 * controller owns lifecycle changes; this component only emits descriptors.
 */
export const StructuredToolParts: CatalogueComponent<StructuredToolPartsProps> = (
  props: StructuredToolPartsProps,
): UIElement => {
  const {
    children,
    controller,
    parts: suppliedParts,
    entries,
    label = "tool parts",
    maxMaterialized = DEFAULT_STRUCTURED_TOOL_PART_MATERIALIZED,
    offset = 0,
    followTail = true,
    emptyLabel = "no tool parts",
    ...rest
  } = props;
  const limit = boundedMaterialized(maxMaterialized);
  const source = controller?.snapshot.parts ?? suppliedParts;
  const logicalCount =
    controller?.snapshot.parts.length ?? suppliedParts?.length ?? entries?.length ?? 0;
  const windowLimit = logicalCount > limit ? Math.max(1, limit - 1) : limit;
  const window =
    controller !== undefined
      ? controller.materialize(windowLimit, offset, followTail)
      : source === undefined
        ? materializeEntries(entries ?? [], windowLimit, offset, followTail)
        : materializeParts(source, windowLimit, offset, followTail);
  const omitted = Math.max(0, logicalCount - window.length);
  const content =
    window.length === 0
      ? [EmptyState({ message: emptyLabel })]
      : window.map((part, index) => toolPartRow(part, rest.id, index));
  if (omitted > 0)
    content.unshift(Text({ text: `tool parts: ${String(omitted)} omitted`, tone: "muted" }));
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? content : [...content, children],
      label,
      style: { ...rest.style, layout: { ...rest.style?.layout, direction: "column" } },
      semantics: {
        ...rest.semantics,
        role: "log",
        name: rest.semantics?.name ?? label,
        value: `${String(logicalCount)} ${logicalCount === 1 ? "tool part" : "tool parts"}`,
        description:
          rest.semantics?.description ??
          (followTail ? "following tail" : "scroll position retained"),
      },
    }),
  );
};

function toolPartRow(
  part: StructuredToolPart,
  ownerId: UICommonProps["id"],
  index: number,
): UIElement {
  const expanded = part.expanded === true;
  const title = bounded(
    part.title ?? part.toolName ?? part.kind,
    MAX_STRUCTURED_TOOL_PART_PREVIEW_LENGTH,
  );
  const payload = payloadText(part);
  const visiblePayload = bounded(
    expanded ? payload : payload.replace(/\s+/gu, " "),
    expanded ? MAX_STRUCTURED_TOOL_PART_RENDER_LENGTH : MAX_STRUCTURED_TOOL_PART_PREVIEW_LENGTH,
  );
  const actionChildren: UIElement[] = [
    Button({
      id: scopedNodeId(ownerId, "tool-part-toggle", part.id, index),
      label: expanded ? "collapse tool part" : "expand tool part",
      commandId: expanded ? "tool-part.collapse" : "tool-part.expand",
      bindings: [
        createActionBinding({
          actionId: structuredToolPartActionId(
            part.id,
            expanded ? "collapse" : "expand",
            part.attemptToken,
          ),
          commandId: expanded ? "tool-part.collapse" : "tool-part.expand",
          title: expanded ? `collapse ${title}` : `expand ${title}`,
          keyboardRoutes: [{ keys: ["Enter"] }],
        }),
      ],
      children: Text({ text: expanded ? "collapse" : "expand", tone: "muted" }),
    }),
  ];
  for (const action of structuredToolPartActions(part)) {
    actionChildren.push(
      Button({
        id: scopedNodeId(ownerId, `tool-part-${action.kind}`, action.partId, index),
        label: action.kind,
        commandId: action.commandId,
        bindings: [
          createActionBinding({
            actionId: action.id,
            commandId: action.commandId,
            title: `${action.kind} ${title}`,
            disabled: !action.enabled,
            keyboardRoutes: [{ keys: [action.kind === "retry" ? "r" : "Escape"] }],
          }),
        ],
        children: Text({ text: action.kind, tone: action.kind === "retry" ? "accent" : "danger" }),
      }),
    );
  }
  const relation =
    part.parentCallId === undefined && part.background !== true
      ? undefined
      : Text({
          text:
            part.background === true
              ? `background task${part.parentCallId === undefined ? "" : ` · parent ${part.parentCallId}`}`
              : `parent ${part.parentCallId}`,
          tone: "muted",
        });
  return scopedView(
    {
      children: [
        Text({ text: `${part.status} · ${title}`, tone: statusTone(part.status) }),
        ...(relation === undefined ? [] : [relation]),
        Text({ text: visiblePayload, tone: part.kind === "error" ? "danger" : "default" }),
        NativeView({ children: actionChildren, style: { layout: { direction: "row" } } }),
      ],
      label: title,
      semantics: {
        role: "listitem",
        name: title,
        value: `${part.status} · ${part.callId}`,
      },
      style: { layout: { direction: "column" } },
    },
    ownerId,
    "structured-tool-part",
    part.id,
    index,
  );
}

function payloadText(part: StructuredToolPart): string {
  const payload = (() => {
    switch (part.kind) {
      case "input":
        return `input: ${part.input}`;
      case "output":
        return `output: ${part.output}`;
      case "error":
        return `error: ${part.error}`;
      case "progress":
        return `progress: ${String(Math.round(part.progress * 100))}%${part.detail === undefined ? "" : ` · ${part.detail}`}`;
      case "tool-hint":
        return `hint: ${part.hint}`;
    }
  })();
  return part.kind === "error" || part.error === undefined
    ? payload
    : `error: ${part.error} · ${payload}`;
}

function statusTone(
  status: StructuredToolPart["status"],
): "default" | "success" | "danger" | "accent" | "muted" {
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "accent";
  if (status === "cancelled") return "muted";
  return "default";
}

function materializeParts(
  parts: readonly StructuredToolPart[],
  limit: number,
  offset: number,
  followTail: boolean,
): readonly StructuredToolPart[] {
  const start = windowStart(parts.length, limit, offset, followTail);
  return parts.slice(start, start + limit);
}

function materializeEntries(
  entries: readonly AgentStreamEntry[],
  limit: number,
  offset: number,
  followTail: boolean,
): readonly StructuredToolPart[] {
  const start = windowStart(entries.length, limit, offset, followTail);
  return structuredToolPartsFromAgentStream(entries.slice(start, start + limit));
}

function windowStart(total: number, limit: number, offset: number, followTail: boolean): number {
  return followTail
    ? Math.max(0, total - limit)
    : Math.min(Math.max(0, Math.floor(offset)), Math.max(0, total - limit));
}

function boundedMaterialized(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_STRUCTURED_TOOL_PART_MATERIALIZED;
  return Math.max(1, Math.min(MAX_STRUCTURED_TOOL_PART_EXPANDED, Math.floor(value)));
}

function bounded(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}...`;
}
