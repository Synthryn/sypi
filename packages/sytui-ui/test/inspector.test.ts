import { describe, expect, it } from "vitest";

import { renderElement } from "@sytui/jsx";
import {
  Inspector,
  MAX_INSPECTOR_DEPTH,
  MAX_INSPECTOR_ITEMS,
  type InspectorSection,
} from "../src/index.ts";
import { childAt, projectUi, requireRender } from "./helpers.ts";

describe("@sytui/ui Inspector", () => {
  it("derives the empty semantic from admitted items and sections", () => {
    expect(Inspector({}).props).toMatchObject({
      semantics: { role: "list", value: "no properties" },
    });
    expect(
      Inspector({ items: [{ id: "only", label: "only", value: "value" }] }).props,
    ).toMatchObject({ semantics: { value: "1 properties" } });
    expect(
      Inspector({
        sections: [{ id: "runtime", label: "runtime", expanded: false }],
      }).props,
    ).toMatchObject({ semantics: { value: "0 properties" } });
  });

  it("bounds indexed admission for large item and section proxies", () => {
    let itemIndexReads = 0;
    let sectionIndexReads = 0;
    const items = new Proxy(
      Array.from({ length: 1_000_000 }, (_, index) => ({
        id: `item-${String(index)}`,
        label: `item ${String(index)}`,
        value: index,
      })),
      {
        get(target, property, receiver) {
          itemIndexReads += Number(Number.isSafeInteger(Number(String(property))));
          return Reflect.get(target, property, receiver) as unknown;
        },
      },
    );
    const sections = new Proxy(
      Array.from({ length: 1_000_000 }, (_, index) => ({
        id: `section-${String(index)}`,
        label: `section ${String(index)}`,
      })),
      {
        get(target, property, receiver) {
          sectionIndexReads += Number(Number.isSafeInteger(Number(String(property))));
          return Reflect.get(target, property, receiver) as unknown;
        },
      },
    );

    const inspector = Inspector({ items, sections, maxItems: 4, maxSections: 3 });

    expect(itemIndexReads).toBe(4);
    expect(sectionIndexReads).toBe(3);
    expect(inspector.props).toMatchObject({ semantics: { value: "4 properties" } });
  });

  it("renders property values with conservative list semantics and an empty state", () => {
    const inspector = Inspector({
      items: [
        { id: "runtime", label: "runtime", value: "node", description: "host runtime" },
        { id: "empty", label: "empty" },
      ],
    });

    expect(inspector.props).toMatchObject({
      semantics: { role: "list", name: "inspector", value: "2 properties" },
    });
    expect(childAt(inspector, 0).props).toMatchObject({
      semantics: { role: "listitem", name: "runtime", value: "node" },
    });
    expect(childAt(inspector, 1).props).toMatchObject({
      semantics: { role: "listitem", name: "empty", value: "not set" },
    });
    expect(Inspector({}).children[0]?.props).toMatchObject({ text: "no properties" });
  });

  it("redacts sensitive values by default and only shows them with explicit policy", () => {
    const secret = "do-not-leak";
    const redacted = Inspector({
      items: [{ id: "token", label: "token", value: secret, sensitive: true }],
    });
    const shown = Inspector({
      sensitiveValuePolicy: "show",
      items: [{ id: "token", label: "token", value: secret, sensitive: true }],
    });

    expect(JSON.stringify(redacted)).not.toContain(secret);
    expect(projectUi(redacted).nodes.some((node) => node.semantics?.value === "[redacted]")).toBe(
      true,
    );
    expect(projectUi(shown).nodes.some((node) => node.semantics?.value === secret)).toBe(true);
  });

  it("bounds nested sections and keeps essential items in the bounded projection", () => {
    const sections: InspectorSection[] = [];
    let nested: InspectorSection = { id: "deep", label: "deep", items: [] };
    for (let index = 0; index < MAX_INSPECTOR_DEPTH + 4; index += 1) {
      nested = {
        id: `section-${String(index)}`,
        label: `section ${String(index)}`,
        sections: [nested],
      };
    }
    sections.push(nested);
    const inspector = Inspector({
      maxItems: MAX_INSPECTOR_ITEMS,
      sections,
      items: [
        { id: "secondary", label: "secondary", value: "later" },
        { id: "required", label: "required", value: "visible", essential: true },
      ],
    });

    expect(inspector.children.length).toBeGreaterThan(0);
    expect(projectUi(inspector).nodes.some((node) => node.semantics?.value === "visible")).toBe(
      true,
    );
    expect(inspector.children.length).toBeLessThan(32);
  });

  it("skips cyclic sections without hiding later siblings", () => {
    const cyclic = {
      id: "cyclic",
      label: "cyclic",
      sections: [] as InspectorSection[],
    };
    cyclic.sections.push(cyclic, {
      id: "sibling",
      label: "sibling",
      items: [{ id: "value", label: "value", value: "visible" }],
    });

    const inspector = Inspector({ sections: [cyclic] });
    const scene = projectUi(inspector);

    expect(scene.nodes.some((node) => node.semantics?.name === "sibling")).toBe(true);
    expect(scene.nodes.some((node) => node.semantics?.value === "visible")).toBe(true);
  });

  it("keeps a later sibling within the section budget after repeated cycles", () => {
    const cyclic = {
      id: "repeated-cycle",
      label: "repeated-cycle",
      sections: [] as InspectorSection[],
    };
    cyclic.sections.push(cyclic, cyclic, {
      id: "budgeted-sibling",
      label: "budgeted-sibling",
      items: [{ id: "budgeted-value", label: "value", value: "visible" }],
    });

    const inspector = Inspector({ maxSections: 2, sections: [cyclic] });
    const scene = projectUi(inspector);

    expect(scene.nodes.some((node) => node.semantics?.name === "budgeted-sibling")).toBe(true);
    expect(scene.nodes.some((node) => node.semantics?.value === "visible")).toBe(true);
  });

  it("keeps every supported viewport bounded while preserving the value semantic", () => {
    for (const columns of [20, 40, 80, 120]) {
      const inspector = Inspector({
        columns,
        items: [{ id: "status", label: "status", value: "ready", essential: true }],
      });
      const rendered = requireRender(
        renderElement(inspector, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        }),
      );
      expect(rendered.cellFrame.columns).toBe(columns);
      expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
      expect(rendered.scene.nodes.some((node) => node.semantics?.value === "ready")).toBe(true);
    }
  });
});
