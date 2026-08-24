import { describe, expect, it } from "vitest";

import { projectElement } from "@sytui/jsx";
import { createScrollBarModel, MAX_SCROLLBAR_TRACK, ScrollArea, Text } from "../src/index.ts";

type ProjectResult = ReturnType<typeof projectElement>;

function requireScrollViewport(result: ProjectResult) {
  if (!result.ok) throw new Error(result.error.code);
  const viewport = result.value.nodes.find((node) => node.kind === "ScrollArea");
  if (viewport === undefined) throw new Error("missing scroll viewport");
  return viewport;
}

function requireScrollBinding(result: ProjectResult) {
  const viewport = requireScrollViewport(result);
  const binding = viewport.bindings[0];
  if (binding === undefined) throw new Error("missing scroll binding");
  return binding;
}

function hasKeyboardRoute(
  routes: readonly { readonly keys: readonly string[] }[],
  key: string,
): boolean {
  return routes.some((route) => route.keys[0] === key);
}

function hasPointerRoute(
  routes: readonly {
    readonly gesture: string;
    readonly button?: string | null;
  }[],
  gesture: string,
  button: string | null,
): boolean {
  return routes.some((route) => route.gesture === gesture && route.button === button);
}

describe("ScrollBarModel", () => {
  it("keeps paging and Home/End movement bounded", () => {
    const model = createScrollBarModel({ contentSize: 100, viewportSize: 10 });

    expect(model).toMatchObject({
      contentSize: 100,
      viewportSize: 10,
      offset: 0,
      maxOffset: 90,
      canScrollUp: false,
      canScrollDown: true,
      geometry: {
        trackSize: 10,
        thumbSize: 1,
        thumbStart: 0,
        maxThumbStart: 9,
        narrow: false,
      },
    });
    expect(model.pageDown().offset).toBe(10);
    expect(model.pageDown().pageUp().offset).toBe(0);
    expect(model.end().offset).toBe(90);
    expect(model.end().pageDown().offset).toBe(90);
    expect(model.end().home().offset).toBe(0);
    expect(model.scrollBy(Number.NaN).offset).toBe(0);
    expect(model.scrollBy(Number.MAX_SAFE_INTEGER).offset).toBe(90);
  });

  it("pages track clicks and preserves the pointer grab offset during drag", () => {
    const model = createScrollBarModel({
      contentSize: 200,
      viewportSize: 20,
      offset: 40,
      trackSize: 20,
    });
    const thumb = model.geometry;

    expect(model.trackPage(thumb.thumbStart)).toBe(model);
    expect(model.trackPage(0).offset).toBeLessThan(model.offset);
    expect(model.trackPage(thumb.trackSize - 1).offset).toBeGreaterThan(model.offset);
    expect(model.dragThumb(thumb.maxThumbStart + 1, 1).offset).toBe(model.maxOffset);
    expect(model.dragThumb(-100, 100).offset).toBe(0);
  });

  it("uses a one-cell narrow fallback and keeps oversized inputs bounded", () => {
    const model = createScrollBarModel({
      contentSize: Number.MAX_SAFE_INTEGER,
      viewportSize: 1,
      offset: Number.MAX_SAFE_INTEGER,
      trackSize: MAX_SCROLLBAR_TRACK + 1,
    });

    expect(model.contentSize).toBe(1_000_000);
    expect(model.offset).toBe(999_999);
    expect(model.geometry.trackSize).toBe(MAX_SCROLLBAR_TRACK);
    expect(model.geometry.narrow).toBe(false);

    const narrow = createScrollBarModel({ contentSize: 100, viewportSize: 2, trackSize: 2 });
    expect(narrow.geometry).toMatchObject({ narrow: true, thumbSize: 1 });
    expect(narrow.trackPage(narrow.geometry.thumbStart)).toBe(narrow);
  });
});

describe("ScrollArea", () => {
  it("projects accessible scroll position and keyboard/mouse routes", () => {
    const scrollbar = createScrollBarModel({ contentSize: 100, viewportSize: 10, offset: 20 });
    const element = ScrollArea({
      id: "results-scroll",
      label: "results",
      scrollbar,
      children: Text({ text: "results" }),
    });
    const scene = projectElement(element, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 80, rows: 24 },
    });

    const viewport = requireScrollViewport(scene);
    expect(viewport.semantics).toMatchObject({
      role: "region",
      name: "results",
      value: "row 20 of 100",
    });
    const binding = requireScrollBinding(scene);
    const keyboardRoutes = binding.keyboardRoutes;
    const pointerRoutes = binding.pointerRoutes;
    expect(hasKeyboardRoute(keyboardRoutes, "Home")).toBe(true);
    expect(hasKeyboardRoute(keyboardRoutes, "End")).toBe(true);
    expect(hasKeyboardRoute(keyboardRoutes, "PageUp")).toBe(true);
    expect(hasKeyboardRoute(keyboardRoutes, "PageDown")).toBe(true);
    expect(hasPointerRoute(pointerRoutes, "scroll", null)).toBe(true);
    expect(hasPointerRoute(pointerRoutes, "drag", "primary")).toBe(true);
  });
});
