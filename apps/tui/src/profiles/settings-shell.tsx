/** @jsxImportSource @sytui/react */
import { ActionBar, Button, NavItem, radioCardVariants, Stack, Switch, Text } from "@sytui/react";
import { createContext, useContext, type ReactNode } from "react";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { appearanceTextColor, type PresentationPalette } from "../presentation/select.ts";
import type { ProfileSettingSection } from "./setting-catalogue.ts";

const PaletteContext = createContext<PresentationPalette | undefined>(undefined);

/** The active palette the shell paints with; undefined keeps the kit's own tokens. */
export const useShellPalette = () => useContext(PaletteContext);

/** Hands the active palette to every palette-aware control below it. */
export const PaletteProvider = PaletteContext.Provider;

type Ink = "text" | "muted" | "focus" | "accent";
type Fill = "canvas" | "surface" | "raised";

/** Foreground ink from the active palette, readable on `on`; spread into `style`. */
export function ink(palette: PresentationPalette | undefined, role: Ink, on: Fill = "canvas") {
  if (!palette) return {};
  const color = {
    text: palette.mist,
    muted: palette.muted,
    focus: palette.indigo,
    accent: palette.coral,
  }[role];
  return {
    paint: {
      foreground: appearanceTextColor(color, palette[on], palette.contrast),
    },
  };
}

/** Surface fill (and optional border) from the active palette; spread into `style`. */
export function fill(
  palette: PresentationPalette | undefined,
  background: Fill,
  border?: "line" | "focus",
  text?: Ink,
) {
  if (!palette) return {};
  return {
    paint: {
      background: palette[background],
      ...(border ? { border: border === "focus" ? palette.indigo : palette.border } : {}),
      ...(text ? ink(palette, text, background).paint : {}),
    },
  };
}

/** Palette-inked text; the kit's `fg-*` classes would paint the dark tokens in every theme. */
export function ShellText({
  text,
  role = "text",
  on = "canvas",
  bold = false,
  grow = false,
}: {
  readonly text: string;
  readonly role?: Ink;
  readonly on?: Fill;
  readonly bold?: boolean;
  readonly grow?: boolean;
}) {
  const palette = useShellPalette();
  const className = [bold ? "bold" : "", grow ? "grow" : ""].filter(Boolean).join(" ");
  return <Text {...(className ? { className } : {})} text={text} style={ink(palette, role, on)} />;
}

/** Reference nav order (`data/design.js` `settingsSections`); each id hosts existing editor sections. */
export const SETTINGS_SECTIONS = [
  { id: "general", label: "General", icon: "settings", ascii: "*" },
  { id: "appearance", label: "Appearance", icon: "star", ascii: "o" },
  { id: "layout", label: "Layout", icon: "menu", ascii: "#" },
  { id: "profiles", label: "Profiles", icon: "user", ascii: "=" },
  { id: "models", label: "Models & accounts", icon: "folder", ascii: "@" },
  { id: "tools", label: "Tools & MCP", icon: "play", ascii: "+" },
  { id: "keybindings", label: "Keybindings", icon: "file", ascii: "k" },
  { id: "privacy", label: "Privacy", icon: "info", ascii: "!" },
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

/** Where settings search lands a field in the nav. */
export function settingsSectionForField(
  section: ProfileSettingSection,
  fieldId: string,
): SettingsSectionId {
  if (fieldId.startsWith("sidebar.")) return "layout";
  switch (section) {
    case "appearance":
      return fieldId === "name" ? "general" : "appearance";
    case "authReferences":
      return "models";
    case "pluginConfiguration":
    case "skills":
      return "tools";
    case "context":
      return "privacy";
    case "instructions":
      return "general";
  }
}

/** One nav entry; plain data so the editor's `OwnActions` scan finds the command it offers. */
export interface SettingsNavItem {
  readonly id: SettingsSectionId;
  readonly commandId: string;
  readonly disabled: boolean;
}

export interface SettingsShellProps {
  readonly columns: number;
  readonly selected: SettingsSectionId;
  readonly nav: readonly SettingsNavItem[];
  readonly actionStart: ReactNode;
  readonly actionEnd: ReactNode;
  /** Active palette; every surface and ink of the shell comes from it. */
  readonly palette?: PresentationPalette | undefined;
  readonly children: ReactNode;
}

export const NAV_WIDTH = 26;

/** Reference Settings frame: left nav, content column and the footer action bar. */
export function SettingsShell({
  columns,
  selected,
  nav,
  actionStart,
  actionEnd,
  palette,
  children,
}: SettingsShellProps) {
  return (
    <PaletteContext.Provider value={palette}>
      <Stack
        className="col bg-canvas"
        direction="column"
        gap={0}
        label="profile settings"
        style={{
          layout: { height: { kind: "fraction", weight: 1 } },
          ...fill(palette, "canvas", undefined, "text"),
        }}
      >
        <Stack
          className="row"
          direction="row"
          gap={0}
          style={{ layout: { height: { kind: "fraction", weight: 1 } } }}
        >
          <Stack
            className="col border-r p-1"
            direction="column"
            gap={1}
            style={{
              layout: { width: { kind: "cells", value: NAV_WIDTH } },
              ...fill(palette, "canvas", "line"),
            }}
          >
            <Stack className="col gap-0" direction="column" gap={0} label="settings sections">
              {SETTINGS_SECTIONS.flatMap((section) => {
                const item = nav.find((candidate) => candidate.id === section.id);
                if (!item) return [];
                const on = section.id === selected;
                const text = on ? "text" : "muted";
                return [
                  <NavItem
                    key={section.id}
                    label={section.label}
                    icon={section.icon}
                    iconFallback={section.ascii}
                    commandId={item.commandId}
                    disabled={item.disabled}
                    selected={on}
                    // The kit's button recipe inverts focus into a filled block; the surface
                    // recipe has no focus cue of its own, so focus is a quiet underline.
                    className="focus:underline"
                    {...(palette
                      ? {
                          style: {
                            recipe: "ui-surface" as const,
                            layout: { padding: 0 },
                            ...fill(palette, on ? "raised" : "canvas"),
                          },
                          partStyles: {
                            marker: {
                              style: ink(palette, "focus", on ? "raised" : "canvas"),
                            },
                            icon: {
                              style: ink(palette, on ? "focus" : "muted", on ? "raised" : "canvas"),
                            },
                            label: {
                              style: ink(palette, text, on ? "raised" : "canvas"),
                            },
                          },
                        }
                      : { style: { recipe: "ui-surface" as const, layout: { padding: 0 } } })}
                  />,
                ];
              })}
            </Stack>
          </Stack>
          <Stack
            className="col p-1"
            direction="column"
            gap={1}
            style={{ layout: { width: { kind: "fraction", weight: 1 } } }}
          >
            {children}
          </Stack>
        </Stack>
        <ActionBar
          columns={columns}
          start={actionStart}
          end={actionEnd}
          style={fill(palette, "canvas")}
          partStyles={{ rule: { style: ink(palette, "muted") } }}
        />
      </Stack>
    </PaletteContext.Provider>
  );
}

export function SectionHeading({
  title,
  description,
}: {
  readonly title: string;
  readonly description: string;
}) {
  return (
    <Stack className="col" direction="column" gap={0}>
      <ShellText role="focus" bold text={title} />
      <ShellText role="muted" text={description} />
    </Stack>
  );
}

export interface ThemeCard {
  readonly id: string;
  readonly name: string;
  readonly commandId: string;
  readonly controlId: string;
  readonly selected: boolean;
  /** `truecolor:rrggbb` values from the preset. */
  readonly title: string;
  readonly colors: {
    readonly canvas: string;
    readonly raised: string;
    readonly text: string;
    readonly muted: string;
    readonly focus: string;
    readonly accent: string;
  };
}

const paint = (foreground: string) => ({ paint: { foreground } });

function ThemePreview({ colors, ascii }: Pick<ThemeCard, "colors"> & { readonly ascii?: boolean }) {
  return (
    <Stack
      className="col"
      direction="column"
      gap={0}
      style={{ paint: { background: colors.canvas, foreground: colors.text } }}
    >
      <Stack
        className="row"
        direction="row"
        gap={0}
        style={{ paint: { background: colors.raised } }}
      >
        <Text style={paint(colors.muted)} text={ascii ? " o o o" : " ● ● ●"} />
      </Stack>
      <Stack className="row" direction="row" gap={0}>
        <Text style={paint(colors.muted)} text="1 " />
        <Text style={paint(colors.focus)} text="const" />
        <Text text=" sy = SyPi();" />
      </Stack>
      <Stack className="row" direction="row" gap={0}>
        <Text style={paint(colors.muted)} text="2 " />
        <Text style={paint(colors.accent)} text="await" />
        <Text text=" sy.run();" />
      </Stack>
      <Stack className="row" direction="row" gap={0}>
        <Text style={paint(colors.muted)} text="3 " />
        <Text text="log(" />
        <Text style={paint(colors.accent)} text={'"Ready"'} />
        <Text text=");" />
      </Stack>
    </Stack>
  );
}

/** Theme radio cards: the title is the radio, the preview is decorative. */
export function ThemeCards({
  cards,
  disabled,
  ascii,
}: {
  readonly cards: readonly ThemeCard[];
  readonly disabled: boolean;
  readonly ascii?: boolean;
}) {
  const palette = useShellPalette();
  return (
    <Stack className="row gap-1" direction="row" gap={1} label="theme">
      {cards.map((card) => {
        const variants = radioCardVariants({ selected: card.selected });
        const indicator = card.selected ? (ascii ? "(*)" : "◉") : ascii ? "( )" : "○";
        return (
          <Button
            key={card.id}
            id={card.controlId}
            label={card.title}
            role="radio"
            variant="ghost"
            commandId={card.commandId}
            disabled={disabled}
            semantics={{
              role: "radio",
              state: { checked: card.selected, selected: card.selected },
            }}
            className={`${variants.root} items-start justify-start`}
            style={{
              layout: { width: { kind: "fraction", weight: 1 } },
              ...fill(palette, "surface", card.selected ? "focus" : "line", "text"),
            }}
          >
            {/* One column child: the Button lays its direct children out in a row. */}
            <Stack className="col gap-1 grow min-w-0" direction="column" gap={1}>
              <Stack className="row gap-1" direction="row" gap={1}>
                <ShellText role={card.selected ? "focus" : "muted"} on="surface" text={indicator} />
                <ShellText bold={card.selected} on="surface" text={card.title} />
              </Stack>
              <ThemePreview colors={card.colors} ascii={ascii === true} />
            </Stack>
          </Button>
        );
      })}
    </Stack>
  );
}

export interface SegmentOption {
  readonly text: string;
  readonly label: string;
  readonly selected: boolean;
  /** Only the option that is not selected dispatches, and it carries the control id. */
  readonly commandId: string;
  readonly controlId: string;
}

export function SegmentedField({
  title,
  options,
  disabled,
  trailing,
}: {
  readonly title: string;
  readonly options: readonly [SegmentOption, SegmentOption];
  readonly disabled: boolean;
  readonly trailing?: ReactNode;
}) {
  const palette = useShellPalette();
  return (
    <ShellCard label={title}>
      <Stack className="row items-center" direction="row" gap={1}>
        <ShellText role="muted" on="surface" text={title} />
        {trailing}
      </Stack>
      <Stack className="row" direction="row" gap={0}>
        {options.map((option) => (
          <Button
            key={option.text}
            variant="ghost"
            className="rounded-md border"
            style={{
              layout: { height: { kind: "cells", value: 3 }, padding: 0 },
              ...fill(
                palette,
                option.selected ? "raised" : "canvas",
                option.selected ? "focus" : "line",
                option.selected ? "text" : "muted",
              ),
            }}
            disabled={disabled}
            label={option.label}
            semantics={{
              role: "button",
              name: option.label,
              state: { selected: option.selected },
            }}
            {...(option.selected ? {} : { commandId: option.commandId, id: option.controlId })}
          >
            {option.text}
          </Button>
        ))}
      </Stack>
    </ShellCard>
  );
}

export interface RailCard {
  readonly title: string;
  readonly description: string;
  readonly shown: boolean;
  readonly shownLabel: string;
  readonly toggleCommandId: string;
  readonly width: number;
  readonly narrowerLabel: string;
  readonly narrowerCommandId: string;
  readonly narrowerDisabled: boolean;
  readonly widerLabel: string;
  readonly widerCommandId: string;
  readonly widerDisabled: boolean;
  readonly configureLabel: string;
  readonly configureId?: string;
  readonly configureCommandId: string;
  readonly disabled: boolean;
}

const SWITCH_WIDTH = {
  layout: { width: { kind: "cells", value: 24 } },
} as const;

/** One-row button props painted from the palette; `auto` sizes it to its label. */
export function rowButton(palette: PresentationPalette | undefined, auto = false) {
  return {
    variant: "ghost" as const,
    style: {
      layout: {
        ...ONE_ROW_BUTTON.style.layout,
        ...(auto ? { width: { kind: "auto" as const } } : {}),
      },
      ...fill(palette, "raised", "line", "text"),
    },
  };
}

/** A bordered surface card; the reference groups every control cluster in one. */
export function ShellCard({
  children,
  label,
  grow = false,
}: {
  readonly children: ReactNode;
  readonly label?: string;
  readonly grow?: boolean;
}) {
  const palette = useShellPalette();
  return (
    <Stack
      className="col rounded-md border"
      direction="column"
      gap={0}
      {...(label === undefined ? {} : { label })}
      style={{
        ...(grow ? { layout: { width: { kind: "fraction", weight: 1 } } } : {}),
        ...fill(palette, "surface", "line", "text"),
      }}
    >
      {children}
    </Stack>
  );
}

function SidebarCard({
  card,
  columns,
  inert,
}: {
  readonly card: RailCard;
  readonly columns: number;
  readonly inert: boolean;
}) {
  const palette = useShellPalette();
  if (inert) {
    // A modal dialog owns the controls; the card behind it keeps only its read-only summary.
    return (
      <ShellCard grow>
        <ShellText role="focus" on="surface" bold text={card.title} />
        <ShellText role="muted" on="surface" text={card.description} />
        <ShellText on="surface" text={`Width (cols)  ${card.width}`} />
      </ShellCard>
    );
  }
  return (
    <ShellCard grow>
      <ShellText role="focus" on="surface" bold text={card.title} />
      {/* Below the title: a 24-cell switch beside it overpaints the title in narrower cards. */}
      <Switch
        columns={columns}
        label={card.shownLabel}
        checked={card.shown}
        commandId={card.toggleCommandId}
        disabled={card.disabled}
        style={{ ...SWITCH_WIDTH, ...ink(palette, "text", "surface") }}
      />
      <ShellText role="muted" on="surface" text={card.description} />
      <Stack className="row" direction="row" gap={1}>
        <ShellText on="surface" grow text="Width (cols)" />
        <Button
          commandId={card.narrowerCommandId}
          disabled={card.disabled || card.narrowerDisabled}
          label={card.narrowerLabel}
          {...rowButton(palette)}
        >
          -
        </Button>
        <ShellText on="surface" bold text={String(card.width)} />
        <Button
          commandId={card.widerCommandId}
          disabled={card.disabled || card.widerDisabled}
          label={card.widerLabel}
          {...rowButton(palette)}
        >
          +
        </Button>
      </Stack>
      <Button
        {...(card.configureId === undefined ? {} : { id: card.configureId })}
        commandId={card.configureCommandId}
        disabled={card.disabled}
        label={card.configureLabel}
        {...rowButton(palette)}
      >
        Configure modules…
      </Button>
    </ShellCard>
  );
}

function Side({ card, name }: { readonly card: RailCard; readonly name: string }) {
  const palette = useShellPalette();
  return (
    <Stack
      className="col rounded-md border"
      direction="column"
      gap={0}
      style={{
        layout: { width: { kind: "cells", value: 10 } },
        ...fill(palette, "surface", "line", "muted"),
      }}
    >
      <ShellText role="muted" on="surface" text={name} />
      <ShellText role="muted" on="surface" text={card.shown ? `${card.width} cols` : "hidden"} />
    </Stack>
  );
}

/** Left/right sidebar cards around the schematic of the workspace they size. */
export function LayoutCards({
  left,
  right,
  columns,
  inert = false,
}: {
  readonly left: RailCard;
  readonly right: RailCard;
  readonly columns: number;
  readonly inert?: boolean;
}) {
  const palette = useShellPalette();
  // The schematic is decorative; narrow terminals give its width to the cards that hold the controls.
  const preview = columns >= 130;
  return (
    <Stack className="row" direction="row" gap={1} label="layout">
      <SidebarCard card={left} columns={columns} inert={inert} />
      {preview ? (
        <Stack className="row" direction="row" gap={0} label="layout preview">
          <Side card={left} name="Left" />
          <Stack
            className="col rounded-md border"
            direction="column"
            gap={0}
            style={{
              layout: { width: { kind: "cells", value: 14 } },
              ...fill(palette, "surface", "line", "muted"),
            }}
          >
            <ShellText role="muted" on="surface" text="Conversation" />
            <ShellText role="muted" on="surface" text="Ask SyPi…" />
          </Stack>
          <Side card={right} name="Right" />
        </Stack>
      ) : null}
      <SidebarCard card={right} columns={columns} inert={inert} />
    </Stack>
  );
}
