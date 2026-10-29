import { expect, it } from "vitest";
import { resolveWorkspaceRails, railPreferences } from "./workspace-rails.ts";
import { validateSidebarLayout } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";

const occupied = { left: true, right: true };
const wide = { left: { width: 40, collapsed: false }, right: { width: 40, collapsed: false } };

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
    left: 20,
    right: 0,
    content: 48,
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
  expect(resolveWorkspaceRails(80, 24, saved, occupied)).toMatchObject({
    left: 0,
    right: 40,
    content: 40,
  });
  expect(resolveWorkspaceRails(59, 24, saved, occupied)).toMatchObject({ left: 0, right: 0 });
  expect(resolveWorkspaceRails(120, 24, saved, occupied)).toMatchObject({
    left: 0,
    right: 40,
    content: 80,
  });
  expect(saved).toEqual({
    left: { width: 40, collapsed: true },
    right: { width: 40, collapsed: false },
  });
  expect(resolveWorkspaceRails(120, 24, wide, { left: true, right: false })).toMatchObject({
    left: 40,
    right: 0,
  });
  expect(resolveWorkspaceRails(59, 24, wide, occupied)).toMatchObject({ left: 0, right: 0 });
  expect(resolveWorkspaceRails(120, 24, wide, occupied)).toMatchObject({ left: 40, right: 40 });
});

it("accepts persisted finite widths then clamps their effective values without rewriting preferences", () => {
  const layout = {
    version: 1,
    modules: [],
    rails: { left: { width: -10, collapsed: false }, right: { width: 1000.5, collapsed: true } },
  };
  const validated = validateSidebarLayout(layout);
  expect(validated.status).toBe("valid");
  if (validated.status !== "valid") throw new Error("layout rejected");
  expect(railPreferences(validated.value.rails)).toEqual({
    left: { width: 16, collapsed: false },
    right: { width: 40, collapsed: true },
  });
  expect(layout.rails.right.width).toBe(1000.5);
  expect(resolveWorkspaceRails(80, 24, validated.value.rails, occupied)).toMatchObject({
    left: 16,
    right: 0,
    content: 64,
  });
});
