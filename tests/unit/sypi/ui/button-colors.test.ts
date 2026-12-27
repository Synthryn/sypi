import { describe, expect, it } from "vitest";
import { recolor } from "../../../../apps/sypi/src/ui/button.tsx";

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
