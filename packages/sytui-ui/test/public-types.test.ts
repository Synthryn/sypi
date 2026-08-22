import { describe, expect, it } from "vitest";
import {
  Box,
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
});
