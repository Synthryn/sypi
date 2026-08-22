import { expect } from "vitest";

import { type UIActionContext, type UIElement } from "../src/index.ts";
import { projectElement, type UIActionRegistry, type UIPropValue } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";

export function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${index}`);
  return child;
}

function isPropRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function propRecord(value: UIPropValue | undefined): Readonly<Record<string, UIPropValue>> | null {
  return value !== undefined && isPropRecord(value) ? value : null;
}

function isPropArray(value: UIPropValue | undefined): value is readonly UIPropValue[] {
  return Array.isArray(value);
}

export function semanticRole(element: UIElement): string | null {
  const semantics = propRecord(element.props.semantics);
  const role = semantics?.role;
  return typeof role === "string" ? role : null;
}

export function semanticValue(element: UIElement): string | null {
  const semantics = propRecord(element.props.semantics);
  const value = semantics?.value;
  return typeof value === "string" ? value : null;
}

export function propArrayItem(
  element: UIElement,
  prop: string,
  index: number,
): UIPropValue | undefined {
  const value = element.props[prop];
  return isPropArray(value) ? value[index] : undefined;
}

export function projectUi(element: UIElement): SceneSnapshot {
  const result = projectElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

export function requireRender<Value>(result: {
  readonly ok: boolean;
  readonly value?: Value;
}): Value {
  if (!result.ok || result.value === undefined) throw new Error("render failed");
  return result.value;
}

export function nodeForCommand(
  scene: SceneSnapshot,
  commandId: string,
): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) =>
    candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`missing action node ${commandId}`);
  return node;
}

export function nodeForRole(
  scene: SceneSnapshot,
  role: "button" | "menu",
): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.role === role);
  if (node === undefined) throw new Error(`missing semantic node ${role}`);
  return node;
}

export function scrollDelta(context: UIActionContext): number {
  if (context.inputRoute === "pointer") return 3;
  return context.key === "ArrowDown" ? 1 : -1;
}

export async function dispatchPair(
  registry: UIActionRegistry,
  scene: SceneSnapshot,
  commandId: string,
  key: string,
  gesture: "activate" | "context",
  button: "primary" | "secondary",
): Promise<void> {
  const node = nodeForCommand(scene, commandId);
  await expect(registry.dispatch(scene, node.id, { kind: "keyboard", key })).resolves.toMatchObject(
    {
      ok: true,
      value: { commandId, inputRoute: "keyboard" },
    },
  );
  await expect(
    registry.dispatch(scene, node.id, { kind: "pointer", gesture, button }),
  ).resolves.toMatchObject({
    ok: true,
    value: { commandId, inputRoute: "pointer" },
  });
}
