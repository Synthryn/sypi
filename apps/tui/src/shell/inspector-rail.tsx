/** @jsxImportSource @sytui/react */
import type { ReactNode } from "react";
import { Button, Stack, Text } from "@sytui/react";
import type { FileChange } from "./file-changes.ts";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";

export const INSPECTOR_COMMANDS = {
  collapse: "rail.collapse.right",
  changes: "rail.group.changes",
} as const;

export interface InspectorRailProps {
  readonly width: number;
  readonly changes: readonly FileChange[];
  readonly changesCollapsed: boolean;
  readonly ascii: boolean;
  /** Sidebar modules (approvals, runtime context) shown below Changes. */
  readonly children?: ReactNode;
}

/** The right rail: Inspector heading with its collapse control, then the Changes card and modules. */
export function InspectorRail({
  width,
  changes,
  changesCollapsed,
  ascii,
  children,
}: InspectorRailProps) {
  // Below this width the rail drops its horizontal padding so labels are not clipped.
  const narrow = width < 26;
  const marker = ascii ? (changesCollapsed ? ">" : "v") : changesCollapsed ? "▸" : "▾";
  return (
    <Stack
      className={`col h-full bg-canvas border-l border-border${narrow ? "" : " px-1"}`}
      direction="column"
      gap={0}
      style={{ layout: { width: { kind: "cells", value: width }, padding: narrow ? 0 : 1 } }}
    >
      <Stack className="row items-center px-1" direction="row" gap={1}>
        <Stack className="row grow min-w-0" direction="row">
          <Text className="bold fg-focus" text="Inspector" />
        </Stack>
        <Button
          className="border-0 rounded-none fg-muted"
          commandId={INSPECTOR_COMMANDS.collapse}
          label="Collapse inspector"
          variant="ghost"
          {...ONE_ROW_BUTTON}
        >
          {ascii ? ">>" : "»"}
        </Button>
      </Stack>
      <Stack className="col pt-1" direction="column" gap={1}>
        <Stack
          className={`col border border-border rounded-lg bg-surface${narrow ? "" : " px-1"}`}
          direction="column"
          gap={0}
        >
          <Stack className="row items-center" direction="row" gap={1}>
            <Button
              className="grow min-w-0 border-0 rounded-none justify-start"
              commandId={INSPECTOR_COMMANDS.changes}
              label={`${changesCollapsed ? "Expand" : "Collapse"} Changes`}
              variant="ghost"
              semantics={{
                role: "button",
                name: "Changes",
                state: { expanded: !changesCollapsed },
              }}
              {...ONE_ROW_BUTTON}
            >
              {`${marker} Changes`}
            </Button>
            <Text
              className="fg-muted"
              text={`${changes.length} ${changes.length === 1 ? "file" : "files"}`}
            />
          </Stack>
          {changesCollapsed ? null : changes.length === 0 ? (
            <Text className="fg-muted px-1" text="No file changes yet" />
          ) : (
            changes.map((change) => (
              <Stack key={change.path} className="row items-center" direction="row" gap={1}>
                <Text className="grow min-w-0 truncate" text={change.path} />
                <Text className="fg-success" text={`+${change.added}`} />
                <Text className="fg-danger" text={`${ascii ? "-" : "−"}${change.removed}`} />
              </Stack>
            ))
          )}
        </Stack>
        {children}
      </Stack>
    </Stack>
  );
}

/** What a collapsed rail leaves behind: one expand control. */
export function CollapsedRailStrip({
  side,
  width,
  ascii,
}: {
  readonly side: "left" | "right";
  readonly width: number;
  readonly ascii: boolean;
}) {
  const glyph = side === "left" ? (ascii ? ">>" : "»") : ascii ? "<<" : "«";
  return (
    <Stack
      className={`col h-full bg-canvas ${side === "left" ? "border-r" : "border-l"} border-border`}
      direction="column"
      gap={0}
      style={{ layout: { width: { kind: "cells", value: width } } }}
    >
      <Button
        commandId={`rail.expand.${side}`}
        label={side === "left" ? "Expand sessions" : "Expand inspector"}
        variant="ghost"
        {...ONE_ROW_BUTTON}
      >
        {glyph}
      </Button>
    </Stack>
  );
}
