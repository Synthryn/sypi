import { expect, it } from "vitest";
import { resolveWorkspaceRails, railPreferences } from "./workspace-rails.ts";
import { validateSidebarLayout } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { pluginHostViewport } from "../plugins/layout-viewport.ts";

const occupied = { left: true, right: true };
const wide = {
  left: { width: 40, collapsed: false },
  right: { width: 40, collapsed: false },
};

it("auto collapses at the narrow threshold without consuming composer space", () => {
  expect(resolveWorkspaceRails(59, 24, undefined, occupied)).toMatchObject({
    left: 0,
    right: 0,
    content: 59,
  });
  expect(resolveWorkspaceRails(60, 24, undefined, occupied)).toMatchObject({
    left: 20,
    right: 0,
    content: 40,
  });
  expect(resolveWorkspaceRails(67, 24, undefined, occupied, true)).toMatchObject({
    left: 0,
    right: 0,
  });
  expect(resolveWorkspaceRails(68, 24, undefined, occupied, true)).toMatchObject({
    left: 28,
    right: 0,
    content: 40,
  });
  expect(resolveWorkspaceRails(120, 19, wide, occupied)).toMatchObject({
    left: 0,
    right: 0,
    content: 120,
  });
});

it("clamps two maximum rails to leave forty composer and approval columns", () => {
  expect(resolveWorkspaceRails(120, 24, wide, occupied)).toMatchObject({
    left: 40,
    right: 40,
    content: 40,
  });
  expect(resolveWorkspaceRails(80, 24, wide, occupied)).toMatchObject({
    left: 20,
    right: 20,
    content: 40,
  });
  expect(resolveWorkspaceRails(72, 24, wide, occupied)).toMatchObject({
    left: 16,
    right: 16,
    content: 40,
  });
  expect(resolveWorkspaceRails(71, 24, wide, occupied)).toMatchObject({
    left: 31,
    right: 0,
    content: 40,
  });
});

it("restores saved widths after resizing and respects independently collapsed or empty rails", () => {
  const saved = structuredClone(wide);
  saved.left.collapsed = true;
  // A collapsed rail keeps a three-column strip holding its expand control.
  expect(resolveWorkspaceRails(80, 24, saved, occupied)).toMatchObject({
    left: 3,
    right: 37,
    content: 40,
    strip: { left: true, right: false },
  });
  expect(resolveWorkspaceRails(59, 24, saved, occupied)).toMatchObject({
    left: 0,
    right: 0,
  });
  expect(resolveWorkspaceRails(120, 24, saved, occupied)).toMatchObject({
    left: 3,
    right: 40,
    content: 77,
  });
  expect(resolveWorkspaceRails(120, 24, saved, { left: false, right: true })).toMatchObject({
    left: 0,
    strip: { left: false },
  });
  expect(saved).toEqual({
    left: { width: 40, collapsed: true },
    right: { width: 40, collapsed: false },
  });
  expect(resolveWorkspaceRails(120, 24, wide, { left: true, right: false })).toMatchObject({
    left: 40,
    right: 0,
  });
  expect(resolveWorkspaceRails(59, 24, wide, occupied)).toMatchObject({
    left: 0,
    right: 0,
  });
  expect(resolveWorkspaceRails(120, 24, wide, occupied)).toMatchObject({
    left: 40,
    right: 40,
  });
});

it("keeps writes strict while normalizing legacy rail preferences on read", () => {
  for (const width of [-10, 15, 41, 1000.5, 20.5]) {
    expect(
      validateSidebarLayout({
        version: 1,
        modules: [],
        rails: {
          left: { width, collapsed: false },
          right: { width: 20, collapsed: true },
        },
      }),
    ).toEqual({ status: "invalid", reason: "invalid-sidebar" });
  }
  for (const [width, expected] of [
    [1000.5, 40],
    [-10, 16],
    [20.5, 21],
    [NaN, 20],
    [Infinity, 20],
  ] as const) {
    expect(
      railPreferences({
        left: { width, collapsed: false },
        right: { width: 20, collapsed: true },
      }).left.width,
    ).toBe(expected);
  }
  expect(railPreferences()).toEqual({
    left: { width: 28, collapsed: false },
    right: { width: 30, collapsed: false },
  });
  expect(resolveWorkspaceRails(150, 40, undefined, occupied)).toMatchObject({
    left: 28,
    right: 30,
    content: 92,
  });
});

it("allocates rails within the host remaining between extension side slots", () => {
  const viewport = pluginHostViewport({ columns: 120, rows: 24 }, { left: true, right: true });
  const rails = resolveWorkspaceRails(viewport.columns, viewport.rows, wide, occupied);
  expect(viewport).toEqual({ columns: 60, rows: 24 });
  expect(rails).toMatchObject({ left: 20, right: 0, content: 40 });
  const narrow = pluginHostViewport({ columns: 116, rows: 24 }, { left: true, right: true });
  expect(resolveWorkspaceRails(narrow.columns, narrow.rows, wide, occupied)).toMatchObject({
    left: 0,
    right: 0,
    content: narrow.columns,
  });
  expect(pluginHostViewport({ columns: 120, rows: 24 }, { left: false, right: false })).toEqual({
    columns: 120,
    rows: 24,
  });
});
