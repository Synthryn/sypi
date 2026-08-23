import { DEFAULT_THEME, type SceneRenderInteraction, type StyleTheme } from "@sytui/core";
import {
  ACCESSIBILITY_REVISION,
  SYTUI_CORE_REVISION,
  type AccessibilitySnapshot,
  type CellFrame,
  type SceneSnapshot,
} from "@sytui/spec";

export const canonicalSessionGeneration = 7n;
export const canonicalViewport = Object.freeze({ columns: 20, rows: 4 });
export const canonicalInputSelection = Object.freeze({ cursor: 2 });
export const canonicalTheme: StyleTheme = Object.freeze({
  ...DEFAULT_THEME,
  id: "adapter-conformance-canonical",
  glyphs: Object.freeze({
    ...DEFAULT_THEME.glyphs,
    horizontal: Object.freeze({ unicode: "╸", ascii: "=" }),
  }),
});

export const canonicalStatefulTheme: StyleTheme = Object.freeze({
  ...DEFAULT_THEME,
  id: "adapter-conformance-stateful",
  recipes: Object.freeze({
    stateful: Object.freeze({
      base: Object.freeze({ paint: Object.freeze({ background: "surface" }) }),
      variants: Object.freeze([
        Object.freeze({
          when: Object.freeze({ state: Object.freeze({ focus: true }) }),
          style: Object.freeze({ paint: Object.freeze({ background: "focus" }) }),
        }),
        Object.freeze({
          when: Object.freeze({ state: Object.freeze({ selected: true }) }),
          style: Object.freeze({ paint: Object.freeze({ background: "selection" }) }),
        }),
      ]),
    }),
  }),
});

export interface CanonicalAdapterVector {
  readonly scene: SceneSnapshot;
  readonly accessibility: AccessibilitySnapshot;
  readonly cellFrame: CellFrame;
  readonly interaction: SceneRenderInteraction;
}

export const canonicalVector = {
  scene: {
    spec: {
      contractId: "sytui.core",
      revision: SYTUI_CORE_REVISION,
    },
    sessionGeneration: "7",
    baseRevision: null,
    revision: "1",
    surfaces: [
      {
        id: "1",
        kind: "fullscreen",
        columns: 20,
        rows: 4,
        ownership: "entire-viewport",
      },
    ],
    roots: [
      {
        surfaceId: "1",
        nodeId: "1",
      },
    ],
    nodes: [
      {
        id: "1",
        kind: "View",
        children: ["2", "3"],
        props: {
          kind: "view",
          label: "",
        },
        style: {
          layout: {
            direction: "column",
            width: {
              kind: "auto",
            },
            height: {
              kind: "auto",
            },
            gap: 0,
            padding: 0,
            overflow: "visible",
          },
          paint: {
            foreground: "default",
            background: "default",
            emphasis: [],
          },
          interaction: {
            disabled: false,
            focusable: false,
            pointerEvents: "auto",
          },
        },
        semantics: null,
        bindings: [],
        portalTarget: null,
      },
      {
        id: "2",
        kind: "Text",
        children: [],
        props: {
          kind: "text",
          text: "────",
          selectable: false,
          glyph: "horizontal",
        },
        style: {
          layout: {
            direction: "column",
            width: {
              kind: "auto",
            },
            height: {
              kind: "auto",
            },
            gap: 0,
            padding: 0,
            overflow: "visible",
          },
          paint: {
            foreground: "default",
            background: "default",
            emphasis: [],
          },
          interaction: {
            disabled: false,
            focusable: false,
            pointerEvents: "auto",
          },
        },
        semantics: {
          role: "status",
          name: "divider",
          description: null,
          value: null,
          state: {
            checked: null,
            disabled: false,
            expanded: null,
            selected: false,
          },
          relationships: [],
          live: "off",
          sensitive: false,
        },
        bindings: [
          {
            actionId: "11012495407166909529",
            commandId: "conformance.activate",
            title: "activate",
            disabled: false,
            keyboardRoutes: [
              {
                keys: ["Enter"],
              },
            ],
            pointerRoutes: [
              {
                gesture: "activate",
                button: "primary",
              },
            ],
          },
        ],
        portalTarget: null,
      },
      {
        id: "3",
        kind: "Input",
        children: [],
        props: {
          kind: "input",
          value: "a界b",
          placeholder: "",
          multiline: false,
        },
        style: {
          layout: {
            direction: "column",
            width: {
              kind: "auto",
            },
            height: {
              kind: "auto",
            },
            gap: 0,
            padding: 0,
            overflow: "visible",
          },
          paint: {
            foreground: "default",
            background: "default",
            emphasis: [],
          },
          interaction: {
            disabled: false,
            focusable: false,
            pointerEvents: "auto",
          },
        },
        semantics: {
          role: "textbox",
          name: "editor",
          description: null,
          value: null,
          state: {
            checked: null,
            disabled: false,
            expanded: null,
            selected: false,
          },
          relationships: [],
          live: "off",
          sensitive: false,
        },
        bindings: [],
        portalTarget: null,
      },
    ],
  },
  accessibility: {
    spec: {
      contractId: "accessibility",
      revision: ACCESSIBILITY_REVISION,
    },
    sessionGeneration: "7",
    revision: "1",
    focusedNodeId: "3",
    nodes: [
      {
        id: "2",
        parentId: null,
        role: "status",
        name: "divider",
        description: null,
        value: null,
        state: {
          checked: null,
          disabled: false,
          expanded: null,
          selected: false,
        },
        relationships: [],
        actions: ["activate"],
        textRange: {
          start: 0,
          end: 4,
        },
        bounds: {
          column: 0,
          height: 1,
          row: 0,
          width: 4,
          coordinateSpace: "surface-cells",
        },
        redacted: false,
      },
      {
        id: "3",
        parentId: null,
        role: "textbox",
        name: "editor",
        description: null,
        value: null,
        state: {
          checked: null,
          disabled: false,
          expanded: null,
          selected: false,
        },
        relationships: [],
        actions: ["set-value"],
        textRange: {
          start: 0,
          end: 3,
        },
        bounds: {
          column: 0,
          height: 1,
          row: 1,
          width: 5,
          coordinateSpace: "surface-cells",
        },
        redacted: false,
      },
    ],
    textualProjection: [
      {
        nodeId: "2",
        order: 0,
        text: "────",
      },
      {
        nodeId: "3",
        order: 1,
        text: "a界b",
      },
    ],
    liveUpdates: [],
    fullResync: true,
  },
  cellFrame: {
    spec: {
      contractId: "CellFrame",
      revision: "0.2",
    },
    frameId: "1",
    sceneRevision: "1",
    columns: 20,
    rows: 4,
    unicodeProfileHash: "cd006bbe3a24d5834634e93e0dd679d8f04f050371d7aa8f07e553642d8a9a47",
    themeProfileHash: "30d56487fb589cd12f723f361b1de5d8772b728e2fa346e827d052f24d65fee2",
    cursor: {
      column: 3,
      row: 1,
      shape: "bar",
      visible: true,
    },
    styles: [
      {
        id: "0",
        foreground: "default",
        background: "default",
        attributes: [],
      },
      {
        id: "1",
        foreground: "default",
        background: "default",
        attributes: [],
      },
      {
        id: "2",
        foreground: "default",
        background: "blue",
        attributes: ["inverse"],
      },
    ],
    links: [],
    spans: [
      {
        id: "0",
        row: 1,
        startColumn: 0,
        width: 1,
        text: "a",
        styleId: "1",
        linkId: null,
        semanticOwner: "1",
        hitOwner: "1",
        sourceStart: 0,
        sourceEnd: 1,
      },
      {
        id: "1",
        row: 1,
        startColumn: 1,
        width: 2,
        text: "界",
        styleId: "1",
        linkId: null,
        semanticOwner: "1",
        hitOwner: "1",
        sourceStart: 1,
        sourceEnd: 2,
      },
      {
        id: "2",
        row: 1,
        startColumn: 3,
        width: 1,
        text: "b",
        styleId: "1",
        linkId: null,
        semanticOwner: "1",
        hitOwner: "1",
        sourceStart: 2,
        sourceEnd: 3,
      },
      {
        id: "3",
        row: 0,
        startColumn: 0,
        width: 1,
        text: "╸",
        styleId: "1",
        linkId: null,
        semanticOwner: "2",
        hitOwner: "2",
        sourceStart: 0,
        sourceEnd: 1,
      },
      {
        id: "4",
        row: 0,
        startColumn: 1,
        width: 1,
        text: "╸",
        styleId: "1",
        linkId: null,
        semanticOwner: "2",
        hitOwner: "2",
        sourceStart: 1,
        sourceEnd: 2,
      },
      {
        id: "5",
        row: 0,
        startColumn: 2,
        width: 1,
        text: "╸",
        styleId: "1",
        linkId: null,
        semanticOwner: "2",
        hitOwner: "2",
        sourceStart: 2,
        sourceEnd: 3,
      },
      {
        id: "6",
        row: 0,
        startColumn: 3,
        width: 1,
        text: "╸",
        styleId: "1",
        linkId: null,
        semanticOwner: "2",
        hitOwner: "2",
        sourceStart: 3,
        sourceEnd: 4,
      },
    ],
    cells: [
      {
        kind: "head",
        spanId: "3",
      },
      {
        kind: "head",
        spanId: "4",
      },
      {
        kind: "head",
        spanId: "5",
      },
      {
        kind: "head",
        spanId: "6",
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "head",
        spanId: "0",
      },
      {
        kind: "head",
        spanId: "1",
      },
      {
        kind: "continuation",
        spanId: "1",
        headOffset: 1,
      },
      {
        kind: "head",
        spanId: "2",
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
      {
        kind: "empty",
        styleId: "0",
        linkId: null,
      },
    ],
    frameHash: "ed467b1c865f3c583c3b8e76b34a431097ad45f0c8bc7d133ccdfbe4dcdd6830",
  },
  interaction: {
    bindings: [
      {
        actionId: 11012495407166909529n,
        disabled: false,
        id: "conformance.activate",
        contextDomain: "conformance.activate",
        pointerRoutes: [
          {
            gesture: "activate",
            button: "primary",
          },
        ],
        source: "focused-component",
        targetId: 2n,
        title: "activate",
        keyboardRoutes: [
          {
            keys: [
              {
                key: "Enter",
              },
            ],
          },
        ],
      },
    ],
    commandTargets: [
      {
        actionId: 11012495407166909529n,
        commandId: "conformance.activate",
        nodeId: 2n,
        semanticCommandId: "conformance.activate",
      },
    ],
    focusOrder: [],
    focusScopes: [
      {
        id: "root",
        nodeIds: [],
      },
    ],
    hitRegions: [
      {
        clipRect: {
          column: 0,
          height: 2,
          row: 0,
          width: 5,
        },
        disabled: false,
        layer: "content",
        ownerId: 1n,
        ownerSpan: {
          column: 0,
          height: 2,
          row: 0,
          width: 5,
        },
        paintOrder: 1,
        pointerEvents: "none",
        rect: {
          column: 0,
          height: 2,
          row: 0,
          width: 5,
        },
        targetId: 1n,
        visible: true,
      },
      {
        clipRect: {
          column: 0,
          height: 1,
          row: 0,
          width: 4,
        },
        disabled: false,
        layer: "content",
        ownerId: 2n,
        ownerSpan: {
          column: 0,
          height: 1,
          row: 0,
          width: 4,
        },
        paintOrder: 2,
        pointerEvents: "auto",
        rect: {
          column: 0,
          height: 1,
          row: 0,
          width: 4,
        },
        targetId: 2n,
        visible: true,
      },
      {
        clipRect: {
          column: 0,
          height: 1,
          row: 1,
          width: 5,
        },
        disabled: false,
        layer: "content",
        ownerId: 3n,
        ownerSpan: {
          column: 0,
          height: 1,
          row: 1,
          width: 5,
        },
        paintOrder: 3,
        pointerEvents: "auto",
        rect: {
          column: 0,
          height: 1,
          row: 1,
          width: 5,
        },
        targetId: 3n,
        visible: true,
      },
    ],
    parents: [
      {
        childId: 1n,
        parentId: null,
      },
      {
        childId: 2n,
        parentId: 1n,
      },
      {
        childId: 3n,
        parentId: 1n,
      },
    ],
    targets: [
      {
        disabled: false,
        focusable: false,
        layer: "content",
        nodeId: 1n,
        parentId: null,
        pointerEvents: "none",
        visible: true,
      },
      {
        disabled: false,
        focusable: false,
        layer: "content",
        nodeId: 2n,
        parentId: 1n,
        pointerEvents: "auto",
        visible: true,
      },
      {
        disabled: false,
        focusable: false,
        layer: "content",
        nodeId: 3n,
        parentId: 1n,
        pointerEvents: "auto",
        visible: true,
      },
    ],
  },
} as const satisfies CanonicalAdapterVector;

export const canonicalLifecycle = Object.freeze({
  active: Object.freeze({ status: "active" as const, revision: 1n, error: null }),
  disposed: Object.freeze({
    status: "disposed" as const,
    revision: 1n,
    transaction: null,
    error: null,
  }),
});

export const canonicalFailure = Object.freeze({
  redacted: true,
  causeRedacted: true,
  requiresOperation: true,
  requiresExpected: true,
  requiresReceived: true,
  requiresRemedy: true,
});
