import {
  boolSetting,
  choiceSetting,
  intSetting,
  sensitive,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { launchQuiet } from "./ui.ts";

const ui = (label: string) => ({ tab: "Interface", group: "Landing", label });

const enabled = boolSetting({
  id: "hero.enabled",
  default: true,
  description:
    "Open an empty conversation on the landing: the artwork above a centred composer. Off keeps the composer docked at the bottom with the dashboard above it.",
  ui: ui("Landing"),
});
const art = choiceSetting({
  id: "hero.art",
  default: "mountain",
  options: ["mountain", "file", "none"] as const,
  description:
    "The artwork on the landing: the built-in mountains, a file of your own (hero.file), or nothing.",
  ui: ui("Artwork"),
});
const file = sensitive(
  textSetting({
    id: "hero.file",
    default: "",
    empty: true,
    description:
      "Path of your own artwork: a PNG or JPEG picture on graphics terminals, or a text file (braille or blocks, optionally with truecolor escapes) elsewhere. Used when the artwork is `file`.",
    ui: ui("Artwork file"),
  }),
);
const render = choiceSetting({
  id: "hero.render",
  default: "auto",
  options: ["auto", "image", "cells"] as const,
  description:
    "How the artwork is drawn: auto uses pixels on a graphics terminal and braille cells elsewhere; image or cells force one.",
  ui: ui("Artwork drawing"),
});
const tint = choiceSetting({
  id: "hero.tint",
  default: "theme",
  options: ["theme", "original", "mono"] as const,
  description:
    "Colours of the built-in artwork: recoloured from the theme (sun in the accent, moon pale, lines in the text colours), as drawn, or in the text colour alone.",
  ui: ui("Artwork colours"),
});
const fill = boolSetting({
  id: "hero.fill",
  default: true,
  description:
    "Fill the mountains with the raised surface colour in the picture; off draws lines only.",
  ui: ui("Fill the peaks"),
});
const celestial = choiceSetting({
  id: "hero.celestial",
  default: "auto",
  options: ["auto", "sun", "moon"] as const,
  description:
    "What hangs over the built-in mountains: auto shows the moon at night by your local time and the sun by day; sun or moon force one.",
  ui: ui("Sun or moon"),
});
const timeZone = textSetting({
  id: "hero.timeZone",
  default: "",
  empty: true,
  description:
    "IANA time zone that decides day or night for the artwork, such as Europe/Paris. Empty uses this machine's zone, and America/New_York when that is unknown.",
  ui: ui("Time zone"),
});
const nightStartHour = intSetting({
  id: "hero.nightStartHour",
  default: 19,
  min: 0,
  max: 23,
  description: "Hour of the day (0-23, local) when night begins and the moon replaces the sun.",
  ui: ui("Night starts at"),
});
const nightEndHour = intSetting({
  id: "hero.nightEndHour",
  default: 6,
  min: 0,
  max: 23,
  description: "Hour of the day (0-23, local) when night ends and the sun returns.",
  ui: ui("Night ends at"),
});
const maxColumns = intSetting({
  id: "hero.maxColumns",
  default: 96,
  min: 10,
  max: 240,
  description: "Widest the artwork grows, in terminal columns.",
  ui: ui("Artwork width"),
});
const maxRows = intSetting({
  id: "hero.maxRows",
  default: 20,
  min: 2,
  max: 80,
  description: "Tallest the artwork grows, in rows.",
  ui: ui("Artwork height"),
});
const minRows = intSetting({
  id: "hero.minRows",
  default: 6,
  min: 1,
  max: 80,
  description: "Rows the artwork needs; with less room above the composer it is left out.",
  ui: ui("Artwork minimum height"),
});
const detail = intSetting({
  id: "hero.detail",
  default: 30,
  min: 5,
  max: 90,
  description:
    "How much of a braille dot's patch the drawing must cover to raise it, in percent: lower is denser. Applies when the braille art is scaled.",
  ui: ui("Braille threshold"),
});
const alt = textSetting({
  id: "hero.alt",
  default: "Mountains at sunrise",
  description: "What the artwork is called for assistive technology.",
  ui: ui("Artwork description"),
});
const composerWidth = intSetting({
  id: "hero.composerWidth",
  default: 84,
  min: 30,
  max: 240,
  description:
    "Width of the composer on the landing, in columns; it widens to the window once the conversation starts.",
  ui: ui("Composer width"),
});
const below = choiceSetting({
  id: "hero.below",
  default: "dashboard",
  options: ["dashboard", "none"] as const,
  description:
    "What sits under the composer on the landing: the home dashboard (its cards follow the Home dashboard settings) or nothing.",
  ui: ui("Under the composer"),
});
const belowShare = intSetting({
  id: "hero.belowShare",
  default: 40,
  min: 0,
  max: 70,
  description: "Share of the window height, in percent, left under the composer on the landing.",
  ui: ui("Space under the composer"),
});
const transition = boolSetting({
  id: "hero.transition",
  default: true,
  description:
    "Animate the first message: the artwork fades out, the composer glides to the bottom and the conversation fades in. Off switches at once; reduced motion does the same.",
  ui: ui("Animate the first message"),
});
const durationMs = intSetting({
  id: "hero.durationMs",
  default: 420,
  min: 50,
  max: 3000,
  description: "How long the move from the landing to the conversation takes, in milliseconds.",
  ui: ui("Transition time"),
});
const easing = choiceSetting({
  id: "hero.easing",
  default: "ease-in-out",
  options: ["even", "ease-in", "ease-out", "ease-in-out"] as const,
  description: "The curve of the move: even speed, or easing in, out, or both.",
  ui: ui("Transition curve"),
});
const reverse = boolSetting({
  id: "hero.reverse",
  default: true,
  description: "Animate back to the landing when a new, empty conversation opens.",
  ui: ui("Animate back"),
});

export const HERO_SETTINGS: readonly SettingDefinition[] = [
  enabled,
  art,
  file,
  render,
  tint,
  fill,
  celestial,
  timeZone,
  nightStartHour,
  nightEndHour,
  maxColumns,
  maxRows,
  minRows,
  detail,
  alt,
  composerWidth,
  below,
  belowShare,
  transition,
  durationMs,
  easing,
  reverse,
];

export type Easing = "even" | "ease-in" | "ease-out" | "ease-in-out";

export interface HeroConfig {
  readonly enabled: boolean;
  readonly art: "mountain" | "file" | "none";
  readonly file: string;
  readonly render: "auto" | "image" | "cells";
  readonly tint: "theme" | "original" | "mono";
  readonly fill: boolean;
  readonly celestial: "auto" | "sun" | "moon";
  readonly timeZone: string;
  readonly nightStartHour: number;
  readonly nightEndHour: number;
  readonly maxColumns: number;
  readonly maxRows: number;
  readonly minRows: number;
  readonly detail: number;
  readonly alt: string;
  readonly composerWidth: number;
  readonly below: "dashboard" | "none";
  readonly belowShare: number;
  readonly transition: boolean;
  readonly durationMs: number;
  readonly easing: Easing;
  readonly reverse: boolean;
}

export function heroConfig(get: <T>(definition: SettingDefinition<T>) => T): HeroConfig {
  return {
    enabled: get(enabled) && !get(launchQuiet),
    art: get(art),
    file: get(file),
    render: get(render),
    tint: get(tint),
    fill: get(fill),
    celestial: get(celestial),
    timeZone: get(timeZone),
    nightStartHour: get(nightStartHour),
    nightEndHour: get(nightEndHour),
    maxColumns: get(maxColumns),
    maxRows: get(maxRows),
    minRows: get(minRows),
    detail: get(detail),
    alt: get(alt),
    composerWidth: get(composerWidth),
    below: get(below),
    belowShare: get(belowShare),
    transition: get(transition),
    durationMs: get(durationMs),
    easing: get(easing),
    reverse: get(reverse),
  };
}
