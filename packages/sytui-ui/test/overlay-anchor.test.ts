import { describe, expect, it } from "vitest";

import { renderElement, Text, View } from "@sytui/jsx";
import { Popover } from "../src/overlays.ts";
import { requireRender } from "./helpers.ts";

describe("Popover placement admission", () => {
  it("projects an explicit anchor separately from caller relationships", () => {
    const root = View({
      children: [
        View({
          id: "anchor",
          semantics: { role: "button", name: "anchor" },
          style: {
            layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 4 } },
          },
        }),
        View({
          id: "description",
          semantics: { role: "status", name: "description" },
          children: Text({ text: "description" }),
        }),
        Popover({
          anchorId: "anchor",
          id: "commands",
          label: "commands",
          open: true,
          semantics: { role: "region", relationships: ["description"] },
          children: Text({ text: "MENU" }),
        }),
      ],
    });
    const options = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 8 },
    } as const;
    const rendered = requireRender(renderElement(root, options));
    const outer = rendered.scene.nodes.find((node) => node.semantics?.name === "commands");
    const panel = rendered.scene.nodes.find((node) => node.semantics?.name === "commands surface");
    const anchor = rendered.scene.nodes.find((node) => node.semantics?.name === "anchor");
    const description = rendered.scene.nodes.find((node) => node.semantics?.name === "description");
    expect(outer?.semantics?.relationships).toEqual([description?.id]);
    expect(panel?.semantics?.relationships).toEqual([]);
    expect(panel?.anchorId).toBe(anchor?.id);
    expect(
      rendered.result.layout.placements.find((placement) => placement.id === panel?.id)?.rect,
    ).toEqual({
      height: 1,
      width: 4,
      x: 0,
      y: 2,
    });
    expect(rendered.result.frame.spans.map((span) => span.text).join("")).toContain("MENU");
  });
});
