import type { CommandPaletteClasses } from "sytui";

/**
 * How every searchable list looks: the chosen row tinted with the accent (its text keeps
 * the normal colour, so it stays readable) and the matched letters in bold.
 */
export const LIST_CLASSES: Partial<CommandPaletteClasses> = {
  item: "flex flex-row items-center gap-2 px-2 rounded-row text-foreground data-[hovered]:bg-muted data-[focus-visible]:bg-selected data-[disabled]:text-muted-foreground",
  match: "text-foreground font-bold",
};
