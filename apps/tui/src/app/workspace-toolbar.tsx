/** @jsxImportSource @sytui/react */
import { Button, Stack, Text, type UIActionHandler } from "@sytui/react";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import type { EmbeddableView } from "../presentation/react-bridge.tsx";
import { cx, type ButtonProps, type TextProps, type UIActionBinding } from "sytui/ui";
import { Fragment, type ReactElement } from "react";
import {
  appearanceTextColor,
  displayAppearanceText,
  type PresentationMode,
  type PresentationPalette,
} from "../presentation/select.ts";

export type ToolbarKey =
  | "contextUsage"
  | "originals"
  | "search"
  | "session"
  | "profiles"
  | "plugins"
  | "approvals"
  | "commands"
  | "stop"
  | "usage"
  | "stopStatus"
  | "destinationChange"
  | "continuation"
  | "next";

/** Everything one toolbar surface shows; the workspace decides, this lays it out. */
export interface WorkspaceToolbarView {
  readonly mode: PresentationMode;
  readonly palette: PresentationPalette;
  /** Whether the palette paints the controls; Minimal without an appearance stays unpainted. */
  readonly applyPalette: boolean;
  /** Controls in wrapped rows. */
  readonly rows: readonly (readonly { readonly key: string }[])[];
  readonly rowGap: number;
  readonly bindings: readonly UIActionBinding[];
  readonly ids: {
    readonly keys: string;
    readonly stop: string;
    readonly search: string;
    readonly plugins: string;
    readonly savedUsage: string;
  };
  readonly selected: {
    readonly session: boolean;
    readonly profiles: boolean;
    readonly plugins: boolean;
    readonly approvals: boolean;
    readonly commands: boolean;
  };
  readonly commandsAvailable: boolean;
  readonly searchDisabled: boolean;
  readonly stopDisabled: boolean;
  readonly stopUnknown: boolean;
  readonly usage: {
    readonly label: string;
    readonly disabled: boolean;
    /** Bound to the saved-usage generation, so an opener from before a Close is refused. */
    readonly commandId: string;
  } | null;
  readonly contextUsage: string;
  /** The original-outputs control. */
  readonly originals: EmbeddableView | null;
  /** Commands the toolbar's controls and key bindings carry; owned while the toolbar is mounted. */
  readonly actions?: Readonly<Record<string, UIActionHandler>>;
  readonly stopStatus: string;
  readonly destinationNotice: string | undefined;
  readonly continuationNotice: string | undefined;
  readonly nextLabel: string;
}

const BUTTON_LAYOUT = {
  width: { kind: "auto" as const },
  height: { kind: "cells" as const, value: 1 },
  padding: 0,
};

/** The workspace toolbar: navigation, stop, usage and transient notices. */
export function WorkspaceToolbar({ view }: { view: WorkspaceToolbarView }): ReactElement {
  const { mode, palette, applyPalette } = view;
  const buttonProps = (active: boolean): Pick<ButtonProps, "style" | "className" | "semantics"> =>
    applyPalette
      ? {
          semantics: { role: "button" as const, state: { selected: active } },
          className: active ? "bold rounded-none" : "rounded-none",
          style: {
            layout: BUTTON_LAYOUT,
            paint: active
              ? {
                  background: palette.indigo,
                  foreground: appearanceTextColor(
                    palette.selectionForeground,
                    palette.indigo,
                    palette.contrast,
                  ),
                }
              : {
                  foreground: appearanceTextColor(palette.muted, palette.surface, palette.contrast),
                },
          },
        }
      : {
          semantics: { role: "button" as const, state: { selected: active } },
          className: active ? "fg-accent bold rounded-none" : "fg-muted rounded-none",
          style: { layout: BUTTON_LAYOUT },
        };
  const selection = (
    <Text<Omit<TextProps, "children">>
      {...(applyPalette
        ? {
            style: {
              paint: {
                foreground: appearanceTextColor(
                  palette.selectionForeground,
                  palette.indigo,
                  palette.contrast,
                ),
              },
            },
          }
        : { className: "fg-accent", tone: "accent" as const })}
      text={palette.textDisplay === "ascii" ? ">" : "▸"}
      {...(palette.textDisplay === "ascii" ? {} : { glyph: "selection" as const })}
    />
  );
  const showSelectionMarker = mode === "full" || palette.textDisplay !== undefined;
  const stopStatusPaint: Pick<TextProps, "style" | "className" | "tone"> = applyPalette
    ? {
        style: {
          ...(mode === "full" ? { layout: BUTTON_LAYOUT } : {}),
          paint: {
            foreground: appearanceTextColor(
              view.stopUnknown ? palette.coral : palette.muted,
              palette.surface,
              palette.contrast,
            ),
          },
        },
      }
    : {
        className: "fg-muted",
        tone: view.stopUnknown ? ("danger" as const) : ("muted" as const),
      };
  const nodes: Record<ToolbarKey, ReactElement | null> = {
    contextUsage: <Text text={view.contextUsage} />,
    originals: view.originals ? <view.originals.Component /> : null,
    search: (
      <Button
        id={view.ids.search}
        label="Search"
        commandId="workspace.global-search"
        disabled={view.searchDisabled}
        {...buttonProps(false)}
      >
        {mode === "minimal" ? "Menu" : "Search"}
      </Button>
    ),
    session: (
      <Button label="Session" commandId="workspace.session" {...buttonProps(view.selected.session)}>
        {showSelectionMarker && view.selected.session ? selection : null}
        Session
      </Button>
    ),
    profiles: (
      <Button
        label="Profiles"
        commandId="workspace.profiles"
        {...buttonProps(view.selected.profiles)}
      >
        {showSelectionMarker && view.selected.profiles ? selection : null}
        Profiles
      </Button>
    ),
    plugins: (
      <Button
        id={view.ids.plugins}
        label="Plugins"
        commandId="workspace.plugins"
        {...buttonProps(view.selected.plugins)}
      >
        Plugins
      </Button>
    ),
    approvals: (
      <Button
        label="Approvals"
        commandId="workspace.approvals"
        {...buttonProps(view.selected.approvals)}
      >
        {showSelectionMarker && view.selected.approvals ? selection : null}
        Approvals
      </Button>
    ),
    commands: view.commandsAvailable ? (
      <Button
        label="Commands"
        commandId="workspace.commands"
        {...buttonProps(view.selected.commands)}
      >
        {showSelectionMarker && view.selected.commands ? selection : null}
        Commands
      </Button>
    ) : null,
    stop: (
      <Button
        id={view.ids.stop}
        label="Stop"
        commandId="workspace.stop"
        disabled={view.stopDisabled}
        {...(applyPalette
          ? {
              className: "rounded-none",
              style: {
                layout: BUTTON_LAYOUT,
                paint: {
                  foreground: appearanceTextColor(palette.muted, palette.surface, palette.contrast),
                },
              },
            }
          : { className: "fg-muted rounded-none", style: { layout: BUTTON_LAYOUT } })}
      >
        Stop
      </Button>
    ),
    usage: view.usage ? (
      <Button
        id={view.ids.savedUsage}
        label={view.usage.label}
        commandId={view.usage.commandId}
        disabled={view.usage.disabled}
        {...buttonProps(false)}
      >
        {view.usage.label}
      </Button>
    ) : null,
    stopStatus: view.stopStatus ? (
      <Text
        text={displayAppearanceText(view.stopStatus, palette.textDisplay)}
        {...stopStatusPaint}
      />
    ) : null,
    destinationChange: view.destinationNotice ? (
      <Text
        text={displayAppearanceText(view.destinationNotice, palette.textDisplay)}
        tone="accent"
        {...(mode === "full" ? { style: { layout: BUTTON_LAYOUT } } : {})}
      />
    ) : null,
    continuation: view.continuationNotice ? (
      <Text
        text={view.continuationNotice}
        {...(mode === "full" ? { style: { layout: BUTTON_LAYOUT } } : {})}
      />
    ) : null,
    next: (
      <Text<Omit<TextProps, "children">>
        text={displayAppearanceText(view.nextLabel, palette.textDisplay)}
        {...(applyPalette
          ? {
              style: {
                ...(mode === "full" ? { layout: BUTTON_LAYOUT } : {}),
                paint: {
                  foreground: appearanceTextColor(palette.muted, palette.surface, palette.contrast),
                },
              },
            }
          : { className: "fg-muted", tone: "muted" })}
      />
    ),
  };
  return (
    <Stack
      id={view.ids.keys}
      {...(applyPalette
        ? {
            style: {
              paint: {
                background: palette.surface,
                foreground: appearanceTextColor(palette.mist, palette.surface, palette.contrast),
              },
            },
          }
        : {})}
      className={cx("col", "w-full", applyPalette ? "bg-surface" : undefined)}
      direction="column"
      gap={0}
      bindings={view.bindings}
    >
      {Object.entries(view.actions ?? {}).map(([commandId, handler]) => (
        <OwnedAction key={commandId} commandId={commandId} onAction={handler} />
      ))}
      {view.rows.map((row, index) => (
        <Stack
          key={index}
          className={cx("row", view.rowGap === 0 ? undefined : `gap-${view.rowGap}`)}
          direction="row"
          gap={view.rowGap}
        >
          {row.map((item) => (
            <Fragment key={item.key}>{nodes[item.key as ToolbarKey] ?? null}</Fragment>
          ))}
        </Stack>
      ))}
    </Stack>
  );
}
