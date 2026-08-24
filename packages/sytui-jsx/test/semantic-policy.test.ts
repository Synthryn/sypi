import { describe, expect, it } from "vitest";

import { Text, View, projectElement } from "../src/index.ts";
import type { SceneSnapshot } from "@sytui/spec";

function requireScene(result: ReturnType<typeof projectElement>): SceneSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function project(children: Parameters<typeof View>[0]["children"]): SceneSnapshot {
  return requireScene(
    projectElement(View({ children }), {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 80, rows: 12 },
    }),
  );
}

describe("JSX semantic role policy", () => {
  it("upgrades required control state while preserving explicit compatibility fields", () => {
    const scene = project([
      Text({ id: "radio", text: "Fast", semantics: { role: "radio" } }),
      Text({ id: "switch", text: "Notifications", semantics: { role: "switch" } }),
      Text({
        id: "legacy-radio",
        text: "Legacy",
        semantics: { role: "radio", state: { checked: true, selected: true } },
      }),
    ]);

    expect(scene.nodes.map((node) => node.semantics?.state)).toEqual([
      undefined,
      { checked: false, disabled: false, expanded: null, selected: false },
      { checked: false, disabled: false, expanded: null, selected: false },
      { checked: true, disabled: false, expanded: null, selected: true },
    ]);
  });

  it("defaults expandable and collection roles to their canonical state", () => {
    const scene = project([
      Text({ id: "combobox", text: "Choose", semantics: { role: "combobox" } }),
      Text({ id: "row", text: "Row", semantics: { role: "row" } }),
      Text({ id: "cell", text: "Cell", semantics: { role: "cell" } }),
      Text({ id: "option", text: "Option", semantics: { role: "option" } }),
      Text({ id: "tab", text: "Tab", semantics: { role: "tab" } }),
    ]);
    const semantics = scene.nodes.slice(1).map((node) => node.semantics);

    expect(semantics.map((value) => value?.state)).toEqual([
      { checked: null, disabled: false, expanded: false, selected: false },
      { checked: null, disabled: false, expanded: null, selected: false },
      { checked: null, disabled: false, expanded: null, selected: false },
      { checked: null, disabled: false, expanded: null, selected: false },
      { checked: null, disabled: false, expanded: null, selected: false },
    ]);
  });

  it("uses assertive and polite defaults for live semantic roles", () => {
    const scene = project([
      Text({ id: "alert", text: "Failed", semantics: { role: "alert" } }),
      Text({ id: "status", text: "Ready", semantics: { role: "status" } }),
      Text({ id: "log", text: "Connected", semantics: { role: "log" } }),
      Text({ id: "toolbar", text: "Actions", semantics: { role: "toolbar" } }),
    ]);

    expect(scene.nodes.slice(1).map((node) => node.semantics?.live)).toEqual([
      "assertive",
      "polite",
      "polite",
      "off",
    ]);
  });

  it("keeps explicit off and explicit nullable states untouched", () => {
    const scene = project([
      Text({
        id: "alert",
        text: "Quiet",
        semantics: { role: "alert", live: "off", state: { checked: null } },
      }),
      Text({
        id: "switch",
        text: "Unknown",
        semantics: { role: "switch", state: { checked: null } },
      }),
    ]);

    expect(scene.nodes[1]?.semantics).toMatchObject({
      live: "off",
      state: { checked: null },
    });
    expect(scene.nodes[2]?.semantics?.state.checked).toBe(null);
  });
});
