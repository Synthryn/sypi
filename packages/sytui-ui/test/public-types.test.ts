import { describe, expect, it } from "vitest";
import {
  Box,
  Inspector,
  ResponsiveShell,
  Text,
  type BoxProps,
  type DialogProps,
  type DrawerProps,
  type ResponsiveShellProps,
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UIProps,
  type UISemantics,
  type UIStyle,
  type InspectorItem,
  type InspectorProps,
} from "../src/index.ts";
describe("@sytui/ui public authoring types", () => {
  it("exposes the shared child, key, style, and interaction contracts", () => {
    const id: UIKey = "public-node";
    const style: UIStyle = { layout: { direction: "column" } };
    const semantics: UISemantics = { role: "region", name: "content" };
    const binding: UIActionBinding = { commandId: "content.open" };
    const common: UICommonProps = { id, style, semantics, bindings: [binding] };
    const child: UIChild = [Text({ text: "content" }), "details"];
    const element: UIElement = Box({ ...common, children: child });
    const props: UIProps = common;

    expect(element.kind).toBe("view");
    expect(props).toMatchObject({ id, style, semantics });
  });

  it("exposes props for the operational shell surfaces", () => {
    const box: BoxProps = { label: "box" };
    const dialog: DialogProps = { label: "details", open: true };
    const drawer: DrawerProps = { label: "navigation", open: true };
    const shell: ResponsiveShellProps = {
      columns: 80,
      sidebar: Text({ text: "navigation" }),
    };
    const rendered = ResponsiveShell(shell);

    expect([box, dialog, drawer]).toHaveLength(3);
    expect(rendered.kind).toBe("view");
  });

  it("exposes typed inspector items and safe display policy", () => {
    const item: InspectorItem = {
      id: "version",
      label: "version",
      value: "0.1.0",
      essential: true,
    };
    const props: InspectorProps = {
      columns: 20,
      items: [item],
      sensitiveValuePolicy: "redact",
    };

    expect(Inspector(props).kind).toBe("view");
  });
});
