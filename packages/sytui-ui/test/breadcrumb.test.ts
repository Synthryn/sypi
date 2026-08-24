import { describe, expect, it } from "vitest";
import { renderElement } from "@sytui/jsx";

import { Breadcrumb, MAX_BREADCRUMB_ITEMS } from "../src/index.ts";
import { childAt, requireRender } from "./helpers.ts";

describe("@sytui/ui Breadcrumb", () => {
  it("renders navigable ancestors and a semantic current link", () => {
    const breadcrumb = Breadcrumb({
      id: "path",
      currentId: "src",
      items: [
        { id: "workspace", label: "workspace", commandId: "workspace.open" },
        { id: "src", label: "src" },
      ],
    });

    expect(breadcrumb.props).toMatchObject({
      semantics: { role: "list", name: "breadcrumb", value: "2 breadcrumb items" },
    });
    expect(childAt(breadcrumb, 0).props).toMatchObject({
      semantics: { role: "button", name: "workspace" },
      bindings: [{ commandId: "workspace.open" }],
    });
    expect(childAt(breadcrumb, 1).props).toMatchObject({
      semantics: { role: "separator", value: "›" },
    });
    expect(childAt(breadcrumb, 2).props).toMatchObject({
      semantics: { role: "link", name: "src", value: "current", state: { selected: true } },
    });
  });

  it("keeps path materialization bounded and renders inside narrow viewports", () => {
    const breadcrumb = Breadcrumb({
      items: Array.from({ length: MAX_BREADCRUMB_ITEMS + 3 }, (_, index) => ({
        id: `item-${index}`,
        label: `item ${index}`,
      })),
    });
    expect(breadcrumb.children).toHaveLength(MAX_BREADCRUMB_ITEMS * 2 - 1);
    const rendered = requireRender(
      renderElement(breadcrumb, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 8 },
      }),
    );
    expect(rendered.cellFrame.columns).toBeGreaterThan(0);
    expect(rendered.cellFrame.columns).toBeLessThanOrEqual(20);
  });

  it("keeps item identity when the path is reordered", () => {
    const first = Breadcrumb({
      id: "path",
      items: [
        { id: "workspace", label: "workspace" },
        { id: "src", label: "src" },
      ],
    });
    const reordered = Breadcrumb({
      id: "path",
      items: [
        { id: "src", label: "src" },
        { id: "workspace", label: "workspace" },
      ],
    });

    expect(first.children[0]?.props.id).toBe("path:breadcrumb-item:key-workspace");
    expect(reordered.children[2]?.props.id).toBe("path:breadcrumb-item:key-workspace");
  });
});
