import type { ReactElement } from "react";
import { defineComponent, h, type Component } from "vue";
import {
  Input,
  Overlay,
  Portal,
  Text,
  View,
  jsx,
  jsxs,
  renderElement,
  type UIElement,
} from "@sytui/jsx";
import {
  canonicalizeContractValue,
  contractSuccess,
  type AccessibilitySnapshot,
  type CellFrame,
  type ContractResult,
  type SceneSnapshot,
} from "@sytui/spec";
import {
  reactPrimitive,
  type ReactProjectionContext,
  type ReactSceneProjector,
} from "../../src/index.ts";

export interface EqualityProjection {
  readonly normalized: Readonly<{ readonly canonicalJson: string }>;
  readonly scene: SceneSnapshot;
  readonly accessibility: AccessibilitySnapshot;
  readonly cellFrame: CellFrame;
}

export const equalityProjector: ReactSceneProjector<EqualityProjection> = (element, context) =>
  projectEquality(element, context);

export function nativeShell(text: string, responsiveLabel: string): UIElement {
  return jsxs(
    View,
    {
      id: 1n,
      label: "shell",
      responsive: { wideLabel: responsiveLabel, narrowLabel: "drawer" },
      style: { interaction: { focusable: true } },
      semantics: {
        role: "application",
        name: "shell",
        state: { disabled: false, selected: false },
      },
      children: [
        jsx(Text, {
          id: 2n,
          text,
          semantics: {
            role: "status",
            name: "content",
            value: text,
            state: { disabled: false, selected: false },
          },
          bindings: [{ commandId: "content.activate", title: "activate content" }],
        }),
        jsx(Input, { id: 3n, value: text, placeholder: "write", multiline: true }),
        jsx(Portal, {
          id: 4n,
          target: "modal-layer",
          children: jsx(Overlay, { id: 5n, layer: "modal" }),
        }),
      ],
    },
    "shell",
  );
}

export function reactShell(
  text: string,
  responsiveLabel: string,
  semanticRole: string = "status",
): ReactElement {
  return reactPrimitive(
    "view",
    {
      id: 1n,
      label: "shell",
      responsive: { wideLabel: responsiveLabel, narrowLabel: "drawer" },
      style: { interaction: { focusable: true } },
      semantics: {
        role: "application",
        name: "shell",
        state: { disabled: false, selected: false },
      },
    },
    reactPrimitive("text", {
      id: 2n,
      text,
      semantics: {
        role: semanticRole,
        name: "content",
        value: text,
        state: { disabled: false, selected: false },
      },
      bindings: [{ commandId: "content.activate", title: "activate content" }],
    }),
    reactPrimitive("input", { id: 3n, value: text, placeholder: "write", multiline: true }),
    reactPrimitive(
      "portal",
      { id: 4n, target: "modal-layer" },
      reactPrimitive("overlay", { id: 5n, layer: "modal" }),
    ),
  );
}

export function vueShell(text: string, responsiveLabel: string): Component {
  return defineComponent({
    name: "ReactEqualityVueShell",
    setup() {
      return () =>
        h(
          "view",
          {
            id: 1n,
            label: "shell",
            responsive: { wideLabel: responsiveLabel, narrowLabel: "drawer" },
            style: { interaction: { focusable: true } },
            semantics: {
              role: "application",
              name: "shell",
              state: { disabled: false, selected: false },
            },
          },
          [
            h("text", {
              id: 2n,
              text,
              semantics: {
                role: "status",
                name: "content",
                value: text,
                state: { disabled: false, selected: false },
              },
              bindings: [{ commandId: "content.activate", title: "activate content" }],
              onActivate: () => undefined,
            }),
            h("input", { id: 3n, value: text, placeholder: "write", multiline: true }),
            h("portal", { id: 4n, target: "modal-layer" }, [
              h("overlay", { id: 5n, layer: "modal" }),
            ]),
          ],
        );
    },
  });
}

export function projectNative(
  element: UIElement,
  context: ReactProjectionContext,
): EqualityProjection {
  const projected = projectEquality(element, context);
  if (!projected.ok) throw new Error(projected.error.code);
  return projected.value;
}

function projectEquality(
  element: UIElement,
  context: ReactProjectionContext,
): ContractResult<EqualityProjection> {
  const rendered = renderElement(element, {
    sessionGeneration: context.sessionGeneration,
    revision: context.revision,
    baseRevision: context.baseRevision,
    viewport: context.viewport,
    focusedNodeId: context.focusedNodeId,
    styleEnvironment: context.styleEnvironment,
  });
  if (!rendered.ok) return rendered;
  const normalized = canonicalizeContractValue("SceneSnapshot", rendered.value.scene);
  if (!normalized.ok) return normalized;
  return contractSuccess(
    Object.freeze({
      normalized: normalized.value,
      scene: rendered.value.scene,
      accessibility: rendered.value.result.accessibility,
      cellFrame: rendered.value.cellFrame,
    }),
  );
}
