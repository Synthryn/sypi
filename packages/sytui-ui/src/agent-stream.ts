import type { AgentStreamController, AgentStreamEntry } from "@sytui/controllers";
import type { UICommonProps, UIElement } from "@sytui/jsx";

import type { CatalogueComponent } from "./component-types.ts";
import { Transcript } from "./transcript.ts";

export interface AgentStreamProps extends UICommonProps {
  readonly controller?: AgentStreamController;
  readonly entries?: readonly AgentStreamEntry[];
  readonly label?: string;
  readonly maxMaterialized?: number;
  readonly followTail?: boolean;
  readonly offset?: number;
}

/** Maps agent/tool lifecycle rows onto the bounded Markdown/Diff transcript. */
export const AgentStream: CatalogueComponent<AgentStreamProps> = (
  props: AgentStreamProps,
): UIElement => {
  const {
    controller,
    entries: suppliedEntries,
    label = "agent stream",
    maxMaterialized,
    followTail,
    offset,
    ...rest
  } = props;
  const entries = controller?.snapshot.entries ?? suppliedEntries ?? [];
  return Transcript({
    ...rest,
    entries: entries.map(toTranscriptEntry),
    label,
    ...(maxMaterialized === undefined ? {} : { maxMaterialized }),
    ...(followTail === undefined ? {} : { followTail }),
    ...(offset === undefined ? {} : { offset }),
  });
};

function toTranscriptEntry(entry: AgentStreamEntry) {
  const status = statusLabel(entry.status);
  const content = entry.error === undefined ? entry.content : `${entry.content}\n${entry.error}`;
  return {
    id: entry.id,
    content: `${status}: ${content}`,
    kind: entry.kind === "tool" ? ("plain" as const) : ("markdown" as const),
    label: `${status} · ${entry.title ?? entry.tool ?? entry.kind}`,
    role:
      entry.kind === "assistant"
        ? ("assistant" as const)
        : entry.kind === "tool"
          ? ("tool" as const)
          : ("system" as const),
  };
}

function statusLabel(status: AgentStreamEntry["status"]): string {
  return status === "queued"
    ? "queued"
    : status === "running"
      ? "running"
      : status === "completed"
        ? "completed"
        : status === "failed"
          ? "failed"
          : "cancelled";
}
