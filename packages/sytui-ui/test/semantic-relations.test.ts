import { createActionRegistry, type UISemanticRole } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { Alert, Menu, Radio, Stack, Switch, Table } from "../src/index.ts";
import { dispatchPair, projectUi } from "./helpers.ts";

function semanticNode(scene: ReturnType<typeof projectUi>, role: UISemanticRole, name: string) {
  const node = scene.nodes.find(
    (candidate) => candidate.semantics?.role === role && candidate.semantics.name === name,
  );
  if (node === undefined) throw new Error(`missing ${role} ${name}`);
  return node;
}

function assertSemanticRelationships(scene: ReturnType<typeof projectUi>): void {
  const semanticIds = new Set(
    scene.nodes.filter((node) => node.semantics !== null).map((node) => node.id),
  );
  for (const node of scene.nodes) {
    for (const relationship of node.semantics?.relationships ?? []) {
      expect(semanticIds.has(relationship)).toBe(true);
    }
  }
}

function semanticActionNode(
  scene: ReturnType<typeof projectUi>,
  role: UISemanticRole,
  commandId: string,
) {
  const node = scene.nodes.find(
    (candidate) =>
      candidate.semantics?.role === role &&
      candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`missing ${role} action ${commandId}`);
  return node;
}

describe("@sytui/ui semantic relationship fixtures", () => {
  it("preserves radio and switch group relationships with paired routes", async () => {
    const fixture = Stack({
      id: "preferences",
      semantics: { role: "region", name: "preferences" },
      children: [
        Radio({
          id: "fast",
          label: "Fast",
          selected: true,
          semantics: { role: "radio", relationships: ["preferences"] },
        }),
        Switch({
          id: "notifications",
          label: "Notifications",
          checked: true,
          semantics: { role: "switch", relationships: ["preferences"] },
        }),
      ],
    });
    const scene = projectUi(fixture);
    const preferences = semanticNode(scene, "region", "preferences");
    expect(semanticNode(scene, "radio", "Fast").semantics?.relationships).toEqual([preferences.id]);
    expect(semanticNode(scene, "switch", "Notifications").semantics?.relationships).toEqual([
      preferences.id,
    ]);

    const registry = createActionRegistry();
    expect(registry.register("radio.select", () => undefined)).toMatchObject({ ok: true });
    expect(registry.register("switch.toggle", () => undefined)).toMatchObject({ ok: true });
    await dispatchPair(registry, scene, "radio.select", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "switch.toggle", "Enter", "activate", "primary");
  });

  it("projects grid, row, and cell relationships to semantic targets", () => {
    const scene = projectUi(
      Table({
        id: "jobs",
        label: "jobs",
        columns: [
          { id: "name", label: "name" },
          { id: "state", label: "state" },
        ],
        rows: [
          { id: "build", cells: ["build", "ready"], selected: true },
          { id: "test", cells: ["tests", "running"] },
        ],
      }),
    );
    const grid = semanticNode(scene, "grid", "jobs");
    const header = semanticNode(scene, "row", "jobs columns");
    const rows = [semanticNode(scene, "row", "row build"), semanticNode(scene, "row", "row test")];
    const cells = scene.nodes.filter((node) => node.semantics?.role === "cell");

    expect(grid.semantics?.relationships).toEqual(
      expect.arrayContaining([header.id, ...rows.map((row) => row.id)]),
    );
    expect(cells).toHaveLength(4);
    for (const row of rows) {
      const rowCells = cells.filter((cell) => cell.semantics?.relationships.includes(row.id));
      expect(row.semantics?.relationships).toEqual(
        expect.arrayContaining(rowCells.map((cell) => cell.id)),
      );
    }
    assertSemanticRelationships(scene);
  });

  it("links listbox options and alert dismissal while retaining parity", async () => {
    const menuScene = projectUi(
      Menu({
        id: "actions",
        role: "listbox",
        items: [
          { id: "run", label: "Run", selected: true },
          { id: "stop", label: "Stop" },
        ],
      }),
    );
    const listbox = semanticNode(menuScene, "listbox", "menu");
    const activeOption = semanticNode(menuScene, "option", "Run");
    expect(listbox.semantics?.relationships).toContain(activeOption.id);
    expect(activeOption.semantics?.relationships).toContain(listbox.id);

    const alertScene = projectUi(
      Alert({ id: "notice", message: "build finished", dismissible: true }),
    );
    const alert = semanticNode(alertScene, "alert", "alert");
    const dismiss = semanticActionNode(alertScene, "button", "alert.dismiss");
    expect(dismiss.semantics?.relationships).toEqual([alert.id]);

    const registry = createActionRegistry();
    expect(registry.register("menu.select", () => undefined)).toMatchObject({ ok: true });
    await dispatchPair(registry, menuScene, "menu.select", "Enter", "activate", "primary");
    assertSemanticRelationships(menuScene);
    assertSemanticRelationships(alertScene);
  });
});
