import { describe, expect, it } from "vitest";
import { iconInk, recolor } from "../../../../apps/sypi/src/ui/button.tsx";

// What SyTUI's secondary and quiet buttons pass in, before and after it renamed its hover fills.
const LIBRARY = {
  "0.1.0-alpha.1": {
    cancel:
      "h-8 bg-secondary text-secondary-foreground data-[hovered]:bg-secondary/80 data-[hovered]:text-secondary-foreground data-[pressed]:bg-secondary/60 data-[pressed]:text-secondary-foreground",
    close: "h-8 text-foreground data-[hovered]:bg-secondary data-[pressed]:bg-muted",
  },
  "the renamed fills": {
    cancel:
      "h-8 bg-secondary text-secondary-foreground data-[hovered]:bg-hover data-[hovered]:text-foreground data-[pressed]:bg-secondary/60 data-[pressed]:text-secondary-foreground",
    close:
      "h-8 text-foreground data-[disabled]:bg-transparent data-[hovered]:bg-hover data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground",
  },
} as const;

describe.each(Object.entries(LIBRARY))("Cancel and Close on %s", (_version, classes) => {
  it.each(["cancel", "close"] as const)("%s turns red under the pointer and when pressed", (v) => {
    const names = recolor(classes[v], v).split(/\s+/u);
    const fills = (state: string) => names.filter((name) => name.startsWith(`data-[${state}]:bg-`));
    expect(fills("hovered")).toEqual(["data-[hovered]:bg-danger"]);
    expect(fills("pressed")).toEqual(["data-[pressed]:bg-danger/80"]);
    expect(names).toContain("h-8");
  });
});

describe("keyboard focus on a button whose library fills it", () => {
  // What the renamed SyTUI build adds to a one-row button on a character grid.
  const kit =
    "h-4 data-[focus-visible]:bg-ring data-[focus-visible]:text-ring-foreground data-[focus-visible]:**:text-ring-foreground data-[focus-visible]:**:data-[slot=keyboard]:bg-ring data-[selected]:data-[focus-visible]:bg-ring data-[selected]:data-[focus-visible]:text-ring-foreground data-[focus-visible]:underline";

  it.each(["primary", "secondary", "destructive", "quiet", "cancel", "close"] as const)(
    "%s keeps the app's focus colours, not the library's",
    (variant) => {
      const names = recolor(kit, variant).split(/\s+/u);
      expect(names.filter((name) => /focus-visible\]:.*(?:bg|text)-/u.test(name))).toEqual([]);
      expect(names).toContain("h-4");
      expect(names).toContain("data-[focus-visible]:underline");
    },
  );
});

describe("a button's icon", () => {
  it.each(["cancel", "close"] as const)("on a hovered %s reads on the red fill", (variant) => {
    expect(iconInk(variant, false, true)).toBe("text-on-accent");
  });

  it.each(["primary", "secondary", "destructive", "cancel"] as const)(
    "rests in the colour of the %s button's words",
    (variant) => {
      const words = recolor("h-8 text-foreground", variant).split(/\s+/u);
      expect(words.filter((name) => name.startsWith("text-"))).toEqual([
        iconInk(variant, false, false),
      ]);
    },
  );
});
