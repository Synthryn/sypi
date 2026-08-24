import { describe, expect, it } from "vitest";

import { createExtensionScope, MAX_EXTENSION_SLOTS, Text, type UIElement } from "../src/index.ts";

function textOf(element: UIElement): string {
  const ownText = element.props.text;
  const text = typeof ownText === "string" ? ownText : "";
  return text + element.children.map(textOf).join("");
}

describe("app-local extension slots", () => {
  it("keeps typed custom cells local and supplies bounded clipping context", () => {
    const contexts: Array<{
      readonly id: string;
      readonly width: number;
      readonly columns: number;
    }> = [];
    const first = createExtensionScope({ viewport: { columns: 40, rows: 12 } });
    const second = createExtensionScope({ viewport: { columns: 80, rows: 24 } });
    const cell = first.customCell<{ readonly label: string }>("status", (value, context) => {
      contexts.push({ id: context.id, width: context.maxWidth, columns: context.viewport.columns });
      return Text({ text: value.label });
    });
    const sameId = second.customCell<string>("status", (value) => Text({ text: value }));

    const element = cell({ value: { label: "ready" }, maxWidth: 90, label: "build status" });
    const other = sameId({ value: "separate scope" });

    expect(element.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 40 }, overflow: "clip" },
    });
    expect(element.props.semantics).toMatchObject({
      role: "cell",
      name: "build status",
    });
    expect(textOf(element)).toContain("ready");
    expect(textOf(other)).toContain("separate scope");
    expect(contexts).toEqual([{ id: "status", width: 40, columns: 40 }]);
    expect(first.size).toBe(1);
    expect(second.size).toBe(1);
  });

  it("renders rich runs through the canonical semantic text surface", () => {
    const scope = createExtensionScope();
    const badge = scope.richRun<{ readonly state: "ok" | "failed" }>("state", (value) => ({
      text: value.state,
      tone: "success",
      className: "bold",
    }));

    const element = badge({ value: { state: "ok" }, maxWidth: 12 });

    expect(element.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 12 }, overflow: "clip" },
    });
    expect(element.props.semantics).toMatchObject({ role: "document", name: "state" });
    expect(textOf(element)).toBe("ok");
    expect(element.children[0]?.props).toMatchObject({
      text: "ok",
      style: { paint: { foreground: "success" } },
    });
  });

  it("uses a non-sensitive semantic fallback when a renderer throws", () => {
    const scope = createExtensionScope({ fallback: "not ready" });
    const cell = scope.customCell<string>("secret", () => {
      throw new Error("provider token=should-not-appear");
    });

    const element = cell({ value: "ignored", label: "provider status" });

    expect(textOf(element)).toContain("not ready");
    expect(textOf(element)).not.toContain("provider token");
    expect(element.props.semantics).toMatchObject({
      role: "cell",
      name: "provider status",
      value: "not ready",
    });
    expect(element.children[0]?.props.semantics).toMatchObject({
      role: "status",
      live: "polite",
    });
  });

  it("disposes registrations exactly once and keeps stale callables safe", () => {
    let cleanups = 0;
    const scope = createExtensionScope({ fallback: "gone" });
    const cell = scope.customCell("lifecycle", () => Text({ text: "live" }), {
      onDispose: () => {
        cleanups += 1;
      },
    });

    expect(textOf(cell({ value: null }))).toBe("live");
    cell.dispose();
    cell.dispose();
    expect(cleanups).toBe(1);
    expect(scope.size).toBe(0);
    expect(textOf(cell({ value: null }))).toContain("gone");

    scope.dispose();
    scope.dispose();
    expect(scope.isDisposed).toBe(true);
    expect(cleanups).toBe(1);
    expect(() => scope.customCell("late", () => Text({ text: "never" }))).toThrow("scope disposal");
  });

  it("bounds registration ids and capacity without a global registry", () => {
    const scope = createExtensionScope({ maxSlots: 1 });
    scope.customCell("one", () => Text({ text: "one" }));

    expect(() => scope.customCell("one", () => Text({ text: "duplicate" }))).toThrow(
      "already registered",
    );
    expect(() => scope.richRun("two", () => ({ text: "two" }))).toThrow("at most 1 registrations");
    expect(() => scope.customCell("", () => Text({ text: "empty" }))).toThrow("must not be empty");
    expect(MAX_EXTENSION_SLOTS).toBeGreaterThan(1);
  });
});
