import { describe, expect, it } from "vitest";
import type { UIElement } from "@sytui/jsx";

import { Accordion, MAX_ACCORDION_ITEMS } from "../src/catalogue-phase2.ts";
import { Text } from "../src/controls.ts";
import { ThemePicker } from "../src/theme-picker.ts";
import { WhichKey, type WhichKeyInspection } from "../src/which-key.ts";

describe("phase-two bounded admission", () => {
  it("omits accordion items beyond the hard cap and announces the omission", () => {
    const items = Array.from({ length: MAX_ACCORDION_ITEMS + 3 }, (_, index) => ({
      id: `section-${String(index)}`,
      label: `section ${String(index)}`,
      content: Text({ text: `content ${String(index)}` }),
    }));
    const view = Accordion({ id: "sections", items });

    expect(view.children).toHaveLength(MAX_ACCORDION_ITEMS + 1);
    expect(property(view.children.at(-1), "text")).toBe("some sections omitted");
    expect(view.children.at(-2)).toBeDefined();
  });

  it("honors a smaller accordion admission limit and keeps an empty state useful", () => {
    const view = Accordion({
      items: [
        { id: "one", label: "one", content: Text({ text: "one" }) },
        { id: "two", label: "two", content: Text({ text: "two" }) },
      ],
      maxItems: 1,
    });
    expect(view.children).toHaveLength(2);
    expect(property(view.children.at(-1), "text")).toBe("some sections omitted");
    expect(property(Accordion({ items: [] }).children[0], "text")).toBe("no sections");
  });
});

describe("phase-two Unicode and locale boundaries", () => {
  it("does not split a grapheme while bounding theme labels", () => {
    const label = "👩‍💻".repeat(1_000);
    const picker = ThemePicker({
      id: "themes",
      themes: [
        {
          id: "theme",
          label,
          theme: {
            id: "theme",
            mode: "dark",
            colorDepth: "truecolor",
            tokens: {},
            glyphs: {},
          },
        },
      ],
    });
    const row = picker.children[0];
    const name = semanticName(row);
    const rendered = property(row?.children[0], "text");

    expect(name).toHaveLength(4_096);
    expect(name.endsWith("…")).toBe(true);
    expect(hasUnpairedSurrogate(name)).toBe(false);
    expect(typeof rendered).toBe("string");
    expect(hasUnpairedSurrogate(stringValue(rendered))).toBe(false);
  });

  it("matches which-key prefixes without the process locale", () => {
    const inspection: WhichKeyInspection = {
      revision: 1,
      layers: [],
      truncated: false,
      legend: [
        {
          commandId: "item.next",
          label: "next item",
          source: "application",
          layer: "default",
          targetId: null,
          disabled: false,
          active: true,
          routes: [
            {
              signature: "i>n",
              display: "i n",
              sequence: [],
              multiStroke: true,
            },
          ],
        },
      ],
    };
    const view = WhichKey({ inspection, prefix: "I" });
    const row = view.children[1];
    const semantics = property(row, "semantics");

    expect(stringField(semantics, "value")).toBe("n");
  });
});

function property(element: UIElement | undefined, key: string): unknown {
  const props: unknown = element?.props;
  return isRecord(props) ? props[key] : undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function semanticName(element: UIElement | undefined): string {
  return stringField(property(element, "semantics"), "name");
}

function stringField(value: unknown, key: string): string {
  if (!isRecord(value)) return "";
  return stringValue(value[key]);
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xdc00 && code <= 0xdfff) return true;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    }
  }
  return false;
}
