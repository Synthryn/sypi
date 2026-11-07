import { expect, it } from "vitest";
import { CORE_SIDEBAR_MODULES, selectSidebarModules } from "./sidebar-layout.ts";

const runtimeCatalogue = CORE_SIDEBAR_MODULES.filter(
  (module) => module.key === "core.runtime-context",
);

it("sidebar module selection preserves actual defaults and applies explicit visibility side and expansion", () => {
  expect(selectSidebarModules(undefined, runtimeCatalogue)).toEqual([
    {
      definition: {
        key: "core.runtime-context",
        title: "Runtime context",
        defaultSide: "left",
        defaultPosition: 0,
        defaultExpanded: true,
        available: true,
      },
      preference: {
        key: "core.runtime-context",
        visible: true,
        side: "left",
        position: 0,
        expanded: true,
      },
      effectiveVisible: true,
    },
  ]);

  expect(
    selectSidebarModules(
      [
        {
          key: "core.runtime-context",
          visible: false,
          side: "right",
          position: 2,
          expanded: false,
        },
      ],
      runtimeCatalogue,
    ),
  ).toEqual([
    {
      definition: {
        key: "core.runtime-context",
        title: "Runtime context",
        defaultSide: "left",
        defaultPosition: 0,
        defaultExpanded: true,
        available: true,
      },
      preference: {
        key: "core.runtime-context",
        visible: false,
        side: "right",
        position: 2,
        expanded: false,
      },
      effectiveVisible: false,
    },
  ]);
});

it("sidebar module selection orders eligible registered modules without inventing unavailable entries", () => {
  const secondaryModule = {
    key: "a.secondary-module",
    title: "Secondary module",
    defaultSide: "right",
    defaultPosition: 1,
    defaultExpanded: false,
    available: false,
  } as const;
  const catalogue = [...runtimeCatalogue, secondaryModule];

  const sideOrdered = selectSidebarModules(
    [
      {
        key: "core.runtime-context",
        visible: true,
        side: "left",
        position: 9,
        expanded: true,
      },
      {
        key: "a.secondary-module",
        visible: true,
        side: "right",
        position: 0,
        expanded: false,
      },
    ],
    catalogue,
  );
  expect(sideOrdered.map((selection) => selection.preference.key)).toEqual([
    "core.runtime-context",
    "a.secondary-module",
  ]);
  expect(sideOrdered.map((selection) => selection.effectiveVisible)).toEqual([true, false]);

  const positionOrdered = selectSidebarModules(
    [
      {
        key: "core.runtime-context",
        visible: true,
        side: "left",
        position: 0,
        expanded: true,
      },
      {
        key: "a.secondary-module",
        visible: true,
        side: "left",
        position: 1,
        expanded: false,
      },
    ],
    catalogue,
  );
  expect(positionOrdered.map((selection) => selection.preference.key)).toEqual([
    "core.runtime-context",
    "a.secondary-module",
  ]);

  const keyOrdered = selectSidebarModules(
    [
      {
        key: "core.runtime-context",
        visible: true,
        side: "left",
        position: 0,
        expanded: true,
      },
      {
        key: "a.secondary-module",
        visible: true,
        side: "left",
        position: 0,
        expanded: false,
      },
    ],
    catalogue,
  );
  expect(keyOrdered.map((selection) => selection.preference.key)).toEqual([
    "a.secondary-module",
    "core.runtime-context",
  ]);
  expect(keyOrdered.map((selection) => selection.definition.available)).toEqual([false, true]);
});

it("sidebar module selection isolates input and output values and ignores unregistered preferences", () => {
  const preference = {
    key: "core.runtime-context",
    visible: true,
    side: "right" as const,
    position: 7,
    expanded: false,
  };
  const selections = selectSidebarModules(
    [
      preference,
      {
        key: "unregistered.module",
        visible: true,
        side: "left",
        position: 0,
        expanded: true,
      },
    ],
    runtimeCatalogue,
  );
  const [selection] = selections;

  expect(selections).toHaveLength(1);
  expect(selection?.preference).toMatchObject({
    key: "core.runtime-context",
    visible: true,
    side: "right",
    position: 7,
    expanded: false,
  });
  expect(selection?.preference).not.toBe(preference);
  expect(selection?.definition).not.toBe(CORE_SIDEBAR_MODULES[0]);

  preference.visible = false;
  expect(selection?.preference.visible).toBe(true);
});

it("keeps both core modules on one rail until the user explicitly separates their contents", () => {
  const defaults = selectSidebarModules(undefined);
  expect(defaults.map(({ preference }) => [preference.key, preference.side])).toEqual([
    ["core.runtime-context", "left"],
    ["core.approvals", "left"],
  ]);
  const moved = selectSidebarModules([
    { key: "core.runtime-context", visible: true, side: "right", expanded: true, position: 0 },
  ]);
  expect(moved).toHaveLength(2);
  expect(moved.every(({ preference }) => preference.side === "right")).toBe(true);
  const split = selectSidebarModules([
    { key: "core.runtime-context", visible: true, side: "left", expanded: true, position: 0 },
    { key: "core.approvals", visible: true, side: "right", expanded: true, position: 0 },
  ]);
  expect(split.map(({ preference }) => preference.side)).toEqual(["left", "right"]);
});
