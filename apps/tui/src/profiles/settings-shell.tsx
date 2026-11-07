/** @jsxImportSource @sytui/react */
import { ActionBar, Button, NavList, radioCardVariants, Stack, Switch, Text } from "@sytui/react";
import type { ComponentProps, ReactNode } from "react";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import type { ProfileSettingSection } from "./setting-catalogue.ts";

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
  /** Container bindings, e.g. the `Ctrl+S` save shortcut. */
  readonly bindings?: ComponentProps<typeof Stack>["bindings"];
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
  children,
  bindings,
}: SettingsShellProps) {
  return (
    <Stack
      className="col bg-canvas"
      direction="column"
      gap={0}
      label="profile settings"
      {...(bindings === undefined ? {} : { bindings })}
      style={{ layout: { height: { kind: "fraction", weight: 1 } } }}
    >
      <Stack
        className="row"
        direction="row"
        gap={0}
        style={{ layout: { height: { kind: "fraction", weight: 1 } } }}
      >
        <Stack
          className="col bg-canvas border-border p-1"
          direction="column"
          gap={1}
          style={{ layout: { width: { kind: "cells", value: NAV_WIDTH } } }}
        >
          <NavList
            label="settings sections"
            selectedId={selected}
            items={SETTINGS_SECTIONS.flatMap((section) => {
              const item = nav.find((candidate) => candidate.id === section.id);
              return item
                ? [
                    {
                      id: section.id,
                      label: section.label,
                      icon: section.icon,
                      iconFallback: section.ascii,
                      commandId: item.commandId,
                      disabled: item.disabled,
                    },
                  ]
                : [];
            })}
          />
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
      <ActionBar columns={columns} start={actionStart} end={actionEnd} />
    </Stack>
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
      <Text className="fg-focus bold" text={title} />
      <Text className="fg-muted" text={description} />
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
            style={{ layout: { width: { kind: "fraction", weight: 1 } } }}
          >
            {/* One column child: the Button lays its direct children out in a row. */}
            <Stack className="col gap-1 grow min-w-0" direction="column" gap={1}>
              <Stack className="row gap-1" direction="row" gap={1}>
                <Text className={variants.indicator} text={indicator} />
                <Text className={variants.title} text={card.title} />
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
  return (
    <Stack className="col" direction="column" gap={0} label={title}>
      <Stack className="row items-center" direction="row" gap={1}>
        <Text className="fg-muted" text={title} />
        {trailing}
      </Stack>
      <Stack className="row" direction="row" gap={0}>
        {options.map((option) => (
          <Button
            key={option.text}
            className={`rounded-md border ${option.selected ? "border-focus bg-raised" : "border-border"}`}
            style={{
              layout: { height: { kind: "cells", value: 3 }, padding: 0 },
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
    </Stack>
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

function SidebarCard({
  card,
  columns,
  inert,
}: {
  readonly card: RailCard;
  readonly columns: number;
  readonly inert: boolean;
}) {
  if (inert) {
    // A modal dialog owns the controls; the card behind it keeps only its read-only summary.
    return (
      <Stack
        className="col rounded-md border border-border"
        direction="column"
        gap={0}
        style={{ layout: { width: { kind: "fraction", weight: 1 } } }}
      >
        <Text className="fg-focus bold" text={card.title} />
        <Text className="fg-muted" text={card.description} />
        <Text text={`Width (cols)  ${card.width}`} />
      </Stack>
    );
  }
  return (
    <Stack
      className="col rounded-md border border-border"
      direction="column"
      gap={0}
      style={{ layout: { width: { kind: "fraction", weight: 1 } } }}
    >
      <Stack className="row" direction="row" gap={1}>
        <Text className="fg-focus bold grow" text={card.title} />
        <Switch
          columns={columns}
          label={card.shownLabel}
          checked={card.shown}
          commandId={card.toggleCommandId}
          disabled={card.disabled}
          style={SWITCH_WIDTH}
        />
      </Stack>
      <Text className="fg-muted" text={card.description} />
      <Stack className="row" direction="row" gap={1}>
        <Text className="grow" text="Width (cols)" />
        <Button
          commandId={card.narrowerCommandId}
          disabled={card.disabled || card.narrowerDisabled}
          label={card.narrowerLabel}
          {...ONE_ROW_BUTTON}
        >
          -
        </Button>
        <Text className="bold" text={String(card.width)} />
        <Button
          commandId={card.widerCommandId}
          disabled={card.disabled || card.widerDisabled}
          label={card.widerLabel}
          {...ONE_ROW_BUTTON}
        >
          +
        </Button>
      </Stack>
      <Button
        {...(card.configureId === undefined ? {} : { id: card.configureId })}
        commandId={card.configureCommandId}
        disabled={card.disabled}
        label={card.configureLabel}
        {...ONE_ROW_BUTTON}
      >
        Configure modules…
      </Button>
    </Stack>
  );
}

const side = (card: RailCard, name: string) => (
  <Stack
    className="col rounded-md border border-border"
    direction="column"
    gap={0}
    style={{ layout: { width: { kind: "cells", value: 10 } } }}
  >
    <Text className="fg-muted" text={name} />
    <Text className="fg-muted" text={card.shown ? `${card.width} cols` : "hidden"} />
  </Stack>
);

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
  // The schematic is decorative; narrow terminals give its width to the cards that hold the controls.
  const preview = columns >= 130;
  return (
    <Stack className="row" direction="row" gap={1} label="layout">
      <SidebarCard card={left} columns={columns} inert={inert} />
      {preview ? (
        <Stack className="row" direction="row" gap={0} label="layout preview">
          {side(left, "Left")}
          <Stack
            className="col rounded-md border border-border"
            direction="column"
            gap={0}
            style={{ layout: { width: { kind: "cells", value: 14 } } }}
          >
            <Text className="fg-muted" text="Conversation" />
            <Text className="fg-muted" text="Ask SyPi…" />
          </Stack>
          {side(right, "Right")}
        </Stack>
      ) : null}
      <SidebarCard card={right} columns={columns} inert={inert} />
    </Stack>
  );
}
