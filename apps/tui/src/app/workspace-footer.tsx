/** @jsxImportSource @sytui/react */
import { Button, Stack, StatusLine, Text, type UIActionHandler } from "@sytui/react";
import { cx, type UIActionBinding } from "sytui/ui";
import type { ReactElement } from "react";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import { COMPACT_ROW_BUTTON } from "../presentation/one-row-button.ts";
import {
  appearanceTextColor,
  displayAppearanceText,
  packToolbarRows,
  type PresentationPalette,
} from "../presentation/select.ts";

export type FooterKey = "destination" | "context" | "usage" | "approvals" | "commands" | "stop";

/** What the footer shows and how it wraps; the workspace decides, this lays it out. */
export interface WorkspaceFooterLayout {
  readonly palette: PresentationPalette;
  readonly columns: number;
  readonly selected: {
    readonly approvals: boolean;
    readonly commands: boolean;
  };
  /** Decision shortcuts appear only while there is something to decide or visit. */
  readonly controls: {
    readonly commands: boolean;
    readonly approvals: boolean;
  };
  readonly usage: {
    readonly label: string;
    readonly disabled: boolean;
    /** Bound to the saved-usage generation, so an opener from before a Close is refused. */
    readonly commandId: string;
  } | null;
  /** `Context 36%`, or the whole readback when the ratio is unknown; absent when hidden. */
  readonly context: string | undefined;
  /** `Next: Responses · model`; absent until a snapshot has reported where the next message goes. */
  readonly destination: string | undefined;
  readonly stopDisabled: boolean;
  readonly stopUnknown: boolean;
  readonly searchKeys: string;
  readonly searchDisabled: boolean;
  readonly stopStatus: string;
  readonly destinationNotice: string | undefined;
  readonly continuationNotice: string | undefined;
}

export interface WorkspaceFooterView extends WorkspaceFooterLayout {
  readonly bindings: readonly UIActionBinding[];
  readonly ids: {
    readonly keys: string;
    readonly stop: string;
    readonly savedUsage: string;
  };
  /** Commands the footer's controls and key bindings carry; owned while the footer is mounted. */
  readonly actions?: Readonly<Record<string, UIActionHandler>>;
}
const HINT_COLUMNS = 100;
const GAP = 2;

function usageText(usage: NonNullable<WorkspaceFooterLayout["usage"]>, ascii: boolean): string {
  return usage.label === "Usage" ? `Usage ${ascii ? "v" : "▾"}` : usage.label;
}

/** Controls left to right with their widths; the footer wraps them like the old toolbar did. */
export function footerItems(view: WorkspaceFooterLayout): { key: FooterKey; width: number }[] {
  const ascii = view.palette.textDisplay === "ascii";
  return [
    ...(view.context === undefined
      ? []
      : [{ key: "context" as const, width: view.context.length }]),
    ...(view.usage ? [{ key: "usage" as const, width: usageText(view.usage, ascii).length }] : []),
    ...(view.controls.approvals
      ? [
          {
            key: "approvals" as const,
            width: "Approvals".length + Number(view.selected.approvals),
          },
        ]
      : []),
    ...(view.controls.commands
      ? [
          {
            key: "commands" as const,
            width: "Commands".length + Number(view.selected.commands),
          },
        ]
      : []),
    {
      key: "stop" as const,
      width: (ascii ? "esc stop" : "esc interrupt").length,
    },
    ...(view.destination === undefined
      ? []
      : [{ key: "destination" as const, width: view.destination.length }]),
  ];
}

export function footerRows(
  view: WorkspaceFooterLayout,
): readonly (readonly { key: FooterKey }[])[] {
  const hint = view.columns >= HINT_COLUMNS ? `${view.searchKeys} Commands`.length + GAP : 0;
  return packToolbarRows(footerItems(view), Math.max(1, view.columns - 2 - hint), GAP);
}

/** Rows the footer occupies: its rule, the notices and the packed controls. */
export function footerHeight(view: WorkspaceFooterLayout): number {
  const notices = [view.stopStatus, view.continuationNotice, view.destinationNotice].filter(
    Boolean,
  ).length;
  return 1 + notices + footerRows(view).length;
}

// The selection glyph degrades to ">" on ASCII terminals through the style environment.
const label = (text: string, selected: boolean) => (
  <>
    {selected ? <Text text="▸" glyph="selection" /> : null}
    <Text text={text} />
  </>
);

/** The Full workspace's status footer: Context, Usage, secondary destinations, Stop and notices. */
export function WorkspaceFooter({ view }: { view: WorkspaceFooterView }): ReactElement {
  const { palette } = view;
  const ascii = palette.textDisplay === "ascii";
  const ink = (color: string) => ({
    foreground: appearanceTextColor(color, palette.surface, palette.contrast),
  });
  // The kit's button recipe inverts a selected button into a filled block; the surface recipe
  // leaves selection to the accent ink and marker.
  const control = (selected: boolean) => ({
    variant: "ghost" as const,
    semantics: { role: "button" as const, state: { selected } },
    className: selected ? "bold border-0 rounded-none" : "border-0 rounded-none",
    style: {
      ...(selected ? { recipe: "ui-surface" as const } : {}),
      layout: COMPACT_ROW_BUTTON.style.layout,
      paint: {
        background: palette.surface,
        foreground: appearanceTextColor(
          selected ? palette.indigo : palette.muted,
          palette.surface,
          palette.contrast,
        ),
      },
    },
  });
  const nodes: Record<FooterKey, ReactElement | null> = {
    destination:
      view.destination === undefined ? null : (
        <Text
          text={displayAppearanceText(view.destination, palette.textDisplay)}
          style={{ paint: ink(palette.muted) }}
        />
      ),
    context:
      view.context === undefined ? null : (
        <Text text={view.context} style={{ paint: ink(palette.mist) }} />
      ),
    usage: view.usage ? (
      <Button
        id={view.ids.savedUsage}
        label={view.usage.label}
        commandId={view.usage.commandId}
        disabled={view.usage.disabled}
        {...control(false)}
      >
        {usageText(view.usage, ascii)}
      </Button>
    ) : null,
    approvals: (
      <Button
        label="Approvals"
        commandId="workspace.approvals"
        {...control(view.selected.approvals)}
      >
        {label("Approvals", view.selected.approvals)}
      </Button>
    ),
    commands: (
      <Button label="Commands" commandId="workspace.commands" {...control(view.selected.commands)}>
        {label("Commands", view.selected.commands)}
      </Button>
    ),
    stop: (
      <Button
        id={view.ids.stop}
        label="Stop"
        commandId="workspace.stop"
        disabled={view.stopDisabled}
        {...control(false)}
      >
        {ascii ? "esc stop" : "esc interrupt"}
      </Button>
    ),
  };
  const rows = footerRows(view);
  const notice = (text: string, color: string) => (
    <Text
      className="px-1"
      text={displayAppearanceText(text, palette.textDisplay)}
      style={{ paint: ink(color) }}
    />
  );
  return (
    <Stack
      id={view.ids.keys}
      className={cx("col", "w-full", "border-t")}
      direction="column"
      gap={0}
      bindings={view.bindings}
      style={{
        paint: {
          background: palette.surface,
          foreground: appearanceTextColor(palette.mist, palette.surface, palette.contrast),
          border: palette.border,
        },
      }}
    >
      {Object.entries(view.actions ?? {}).map(([commandId, handler]) => (
        <OwnedAction key={commandId} commandId={commandId} onAction={handler} />
      ))}
      {view.stopStatus
        ? notice(view.stopStatus, view.stopUnknown ? palette.coral : palette.muted)
        : null}
      {view.continuationNotice ? notice(view.continuationNotice, palette.muted) : null}
      {view.destinationNotice ? notice(view.destinationNotice, palette.indigo) : null}
      {rows.map((row, index) => (
        <StatusLine
          key={index}
          className="px-1"
          separator=""
          ascii={ascii}
          left={row.map((item) => nodes[item.key as FooterKey])}
          right={
            index === 0 && view.columns >= HINT_COLUMNS
              ? [
                  <Button
                    key="palette"
                    label="Command palette"
                    commandId="workspace.global-search"
                    disabled={view.searchDisabled}
                    {...control(false)}
                  >
                    {`${view.searchKeys} Commands`}
                  </Button>,
                ]
              : []
          }
        />
      ))}
    </Stack>
  );
}
