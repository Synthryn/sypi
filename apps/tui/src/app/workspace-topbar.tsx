/** @jsxImportSource @sytui/react */
import { Button, SearchField, Stack, Text, type UIActionHandler } from "@sytui/react";
import { cx, type UIActionBinding } from "sytui/ui";
import type { EmbeddableView } from "../presentation/react-bridge.tsx";
import type { ReactElement } from "react";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import { COMPACT_ROW_BUTTON, ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { appearanceTextColor, type PresentationPalette } from "../presentation/select.ts";

/** Rows under which the bar drops its bordered search field for a single line. */
const COMPACT_ROWS = 28;

/** How much of the bar fits; narrower terminals shed the brand name, profile and Inspect first. */
export interface TopBarPlan {
  /** One line without borders. */
  readonly compact: boolean;
  readonly rows: number;
  readonly brandName: boolean;
  readonly profile: boolean;
  readonly inspect: boolean;
  readonly keycap: boolean;
  readonly brackets: boolean;
  /** Side padding and wide gaps; narrow terminals need every cell for controls. */
  readonly padded: boolean;
}

export function topBarPlan(columns: number, rows: number): TopBarPlan {
  const compact = rows < COMPACT_ROWS || columns < 60;
  return {
    compact,
    // A bordered field takes three rows and the bar's own rule a fourth.
    rows: compact ? 1 : 4,
    brandName: columns >= 40,
    profile: columns >= 60,
    inspect: columns >= 60,
    keycap: columns >= 100,
    brackets: columns >= 100,
    padded: columns >= 60,
  };
}

export interface WorkspaceTopBarView {
  readonly palette: PresentationPalette;
  readonly plan: TopBarPlan;
  readonly bindings: readonly UIActionBinding[];
  readonly ids: { readonly keys: string; readonly search: string };
  /** Commands the bar's controls and key bindings carry; owned while the bar is mounted. */
  readonly actions?: Readonly<Record<string, UIActionHandler>>;
  readonly profileLabel: string;
  /** The configured global-search shortcut as shown, e.g. `Ctrl+K`. */
  readonly searchKeys: string;
  readonly selected: { readonly session: boolean; readonly profiles: boolean };
  readonly searchDisabled: boolean;
  /** Inspect toggles the right rail; absent when the workspace has no rails to toggle. */
  readonly inspect: { readonly shown: boolean } | null;
  /** The original-outputs entry; its command is bound to the opening context, so it stays a real control. */
  readonly originals: EmbeddableView | null;
}

/** Wide bars share 5:6:5; narrow ones give the controls on the right the room the search field sheds. */
const side = (weight: number) => ({
  layout: { width: { kind: "fraction" as const, weight }, minWidth: 0 },
});

/** The Full workspace's top bar: brand, profile, search field, Session, Inspect and Settings. */
export function WorkspaceTopBar({ view }: { view: WorkspaceTopBarView }): ReactElement {
  const { palette, plan } = view;
  const ascii = palette.textDisplay === "ascii";
  const ink = (color: string, background: string = palette.canvas) => ({
    foreground: appearanceTextColor(color, background, palette.contrast),
  });
  // The kit's button recipe inverts a selected button into a filled block; the selected control
  // takes the surface recipe so selection reads as accent ink with a marker. The recipe resolves
  // only under sypiTheme(), so test renderers must mount with it.
  const control = (selected: boolean) => ({
    variant: "ghost" as const,
    semantics: { role: "button" as const, state: { selected } },
    className: selected ? "bold border-0 rounded-none shrink-0" : "border-0 rounded-none shrink-0",
    style: {
      ...(selected ? { recipe: "ui-surface" as const } : {}),
      layout: COMPACT_ROW_BUTTON.style.layout,
      paint: {
        background: palette.canvas,
        foreground: ink(selected ? palette.indigo : palette.muted, palette.canvas).foreground,
      },
    },
  });
  // The selection glyph degrades to ">" on ASCII terminals through the style environment.
  const label = (text: string, selected: boolean, bracketed = false) => (
    <>
      {bracketed && plan.brackets ? <Text text="[ " /> : null}
      {selected ? <Text text={ascii ? ">" : "▸"} glyph="selection" /> : null}
      <Text text={text} />
      {bracketed && plan.brackets ? <Text text=" ]" /> : null}
    </>
  );
  const profile =
    view.profileLabel.length > 14 ? `${view.profileLabel.slice(0, 13)}…` : view.profileLabel;
  const chevron = ascii ? "v" : "▾";
  return (
    <Stack
      id={view.ids.keys}
      className={cx(
        "row",
        "w-full",
        "items-center",
        plan.padded ? "gap-2 px-2" : "gap-1",
        plan.compact ? undefined : "border-b",
      )}
      direction="row"
      bindings={view.bindings}
      style={{
        paint: {
          background: palette.canvas,
          foreground: ink(palette.mist).foreground,
          border: palette.border,
        },
      }}
    >
      {Object.entries(view.actions ?? {}).map(([commandId, handler]) => (
        <OwnedAction key={commandId} commandId={commandId} onAction={handler} />
      ))}
      <Stack
        className="row items-center"
        direction="row"
        gap={1}
        style={side(plan.brackets ? 5 : 4)}
      >
        <Text className="bold" text={ascii ? "*" : "◆"} style={{ paint: ink(palette.coral) }} />
        {plan.brandName ? (
          <Text className="bold" text="SyPi" style={{ paint: ink(palette.mist) }} />
        ) : null}
        {plan.profile ? (
          <>
            <Text text={ascii ? "|" : "│"} style={{ paint: ink(palette.border) }} />
            <Button
              label="Switch profile"
              commandId="workspace.global-search"
              disabled={view.searchDisabled}
              {...control(false)}
            >
              {`${profile} ${chevron}`}
            </Button>
          </>
        ) : null}
      </Stack>
      <Stack className="row min-w-0" direction="row" style={side(plan.brackets ? 6 : 5)}>
        <SearchField
          id={view.ids.search}
          label="Search"
          commandId="workspace.global-search"
          disabled={view.searchDisabled}
          placeholder={
            !plan.keycap ? "Search" : ascii ? "Search everything..." : "Search everything…"
          }
          {...(plan.keycap ? { keys: [view.searchKeys] } : {})}
          className={cx("grow min-w-0", plan.compact ? "border-0 rounded-none" : undefined)}
          {...(plan.compact ? ONE_ROW_BUTTON : {})}
        />
      </Stack>
      <Stack
        className="row items-center justify-end"
        direction="row"
        gap={1}
        style={side(plan.brackets ? 5 : 7)}
      >
        {view.originals ? <view.originals.Component /> : null}
        <Button label="Session" commandId="workspace.session" {...control(view.selected.session)}>
          {label("Session", view.selected.session)}
        </Button>
        {plan.inspect && view.inspect ? (
          <Button
            label="Inspect"
            commandId="workspace.inspect"
            {...control(false)}
            className={
              view.inspect.shown
                ? "bold border-0 rounded-none shrink-0"
                : "border-0 rounded-none shrink-0"
            }
          >
            {label("Inspect", false, true)}
          </Button>
        ) : null}
        <Button
          label="Profiles"
          commandId="workspace.profiles"
          {...control(view.selected.profiles)}
        >
          {label("Settings", view.selected.profiles, true)}
        </Button>
      </Stack>
    </Stack>
  );
}
