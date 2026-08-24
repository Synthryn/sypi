import { describe, expect, it } from "vitest";

import { SYTUI_CORE_REVISION, type SceneNode, type SceneSnapshot } from "@sytui/spec";

import {
  createSceneRenderCache,
  renderScene,
  type SceneRenderResult,
} from "../src/render-pipeline.ts";

const layout = {
  direction: "column" as const,
  gap: 0,
  height: { kind: "fraction" as const, weight: 1 },
  overflow: "clip" as const,
  padding: 0,
  width: { kind: "fraction" as const, weight: 1 },
};

const paint = {
  background: "default",
  emphasis: [] as const,
  foreground: "default",
};

const interaction = {
  disabled: false,
  focusable: false,
  pointerEvents: "auto" as const,
};

function textScene(text: string): SceneSnapshot {
  return {
    baseRevision: null,
    nodes: [
      {
        bindings: [],
        children: ["2"],
        id: "1",
        kind: "View",
        portalTarget: null,
        props: { kind: "view", label: null },
        semantics: null,
        style: { interaction, layout, paint },
      },
      {
        bindings: [],
        children: [],
        id: "2",
        kind: "Text",
        portalTarget: null,
        props: { kind: "text", selectable: true, text },
        semantics: null,
        style: {
          interaction,
          layout: { ...layout, height: { kind: "auto" } },
          paint,
        },
      },
    ],
    revision: "1",
    roots: [{ nodeId: "1", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [
      { columns: 80, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 128 },
    ],
  };
}

function fixedTextScene(text: string, revision: string): SceneSnapshot {
  const scene = textScene(text);
  const textNode = scene.nodes[1];
  if (textNode === undefined || textNode.props.kind !== "text") {
    throw new Error("fixed text scene node is missing");
  }
  const root = scene.nodes[0];
  if (root === undefined) throw new Error("fixed text scene root is missing");
  return {
    ...scene,
    baseRevision: revision === "1" ? null : String(BigInt(revision) - 1n),
    nodes: [
      root,
      {
        ...textNode,
        props: { ...textNode.props, text },
        style: {
          ...textNode.style,
          layout: {
            ...textNode.style.layout,
            height: { kind: "cells" as const, value: 1 },
            width: { kind: "cells" as const, value: 20 },
          },
        },
      },
    ],
    revision,
  };
}

function requireViewRoot(scene: SceneSnapshot): SceneNode {
  const root = scene.nodes[0];
  if (root === undefined || root.props.kind !== "view") {
    throw new Error("fixed text scene root is missing");
  }
  return root;
}

type TextSceneNode = Omit<SceneNode, "props"> & {
  readonly props: Extract<SceneNode["props"], { readonly kind: "text" }>;
};

class IndexedSceneNodes extends Array<SceneNode> {
  findIndex(): number {
    throw new Error("delta admission performed a linear node scan");
  }
}

function isTextSceneNode(node: SceneNode | undefined): node is TextSceneNode {
  return node !== undefined && node.props.kind === "text";
}

function requireTextNode(scene: SceneSnapshot): TextSceneNode {
  return requireTextNodeAt(scene, 1);
}

function requireTextNodeAt(scene: SceneSnapshot, index: number): TextSceneNode {
  const node = scene.nodes[index];
  if (!isTextSceneNode(node)) {
    throw new Error("fixed text scene text node is missing");
  }
  return node;
}

function actionBinding(actionId: string): SceneNode["bindings"][number] {
  return {
    actionId,
    commandId: "test.action",
    disabled: false,
    keyboardRoutes: [],
    pointerRoutes: [{ button: "primary", gesture: "activate" }],
    title: `action ${actionId}`,
  };
}

function actionScene(
  firstActionId: string,
  secondActionId: string,
  revision: string,
  baseRevision: string | null,
): SceneSnapshot {
  const scene = textScene("first");
  const root = requireViewRoot(scene);
  const first = requireTextNode(scene);
  const second: TextSceneNode = {
    ...first,
    bindings: [actionBinding(secondActionId)],
    id: "3",
    props: { ...first.props, text: "second" },
  };
  return freezeScene({
    ...scene,
    baseRevision,
    nodes: [
      { ...root, children: ["2", "3"] },
      { ...first, bindings: [actionBinding(firstActionId)] },
      second,
    ],
    revision,
  });
}

function manyBindingDeltaScene(bindingCount: number): Readonly<{
  readonly base: SceneSnapshot;
  readonly next: SceneSnapshot;
}> {
  const template = textScene("before");
  const root = requireViewRoot(template);
  const textNode = requireTextNode(template);
  const bindings = Object.freeze(
    Array.from({ length: bindingCount }, (_, index) => actionBinding(String(index + 1))),
  );
  const base = freezeScene({
    ...template,
    nodes: [{ ...root }, { ...textNode, bindings }],
    revision: "1",
  });
  const next = freezeScene({
    ...base,
    baseRevision: "1",
    nodes: [
      base.nodes[0],
      {
        ...base.nodes[1],
        props: { ...textNode.props, text: "after" },
      },
    ],
    revision: "2",
  });
  return { base, next };
}

function changedFixedTextScene(
  previous: SceneSnapshot,
  text: string,
  revision: string,
): SceneSnapshot {
  const root = requireViewRoot(previous);
  const textNode = requireTextNode(previous);
  return freezeScene({
    ...previous,
    baseRevision: previous.revision,
    nodes: [
      root,
      {
        ...textNode,
        props: { ...textNode.props, text },
      },
    ],
    revision,
  });
}

function indexedDeltaScene(): Readonly<{
  readonly base: SceneSnapshot;
  readonly next: SceneSnapshot;
  readonly resetSourceNodeReads: () => void;
  readonly sourceNodeReads: () => number;
}> {
  const base = fixedTextScene("before", "1");
  let sourceNodeReads = 0;
  const sourceNodes = new Proxy(new IndexedSceneNodes(...base.nodes), {
    get: (target, property, receiver) => {
      if (typeof property === "string" && /^(?:0|[1-9][0-9]*)$/u.test(property)) {
        sourceNodeReads += 1;
        return target[Number(property)];
      }
      if (property === "length") return target.length;
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
  const frozenBase = freezeScene({ ...base, nodes: sourceNodes });
  sourceNodeReads = 0;
  const root = requireViewRoot(frozenBase);
  const textNode = requireTextNode(frozenBase);
  const next = freezeScene({
    ...frozenBase,
    baseRevision: "1",
    nodes: Object.freeze([
      root,
      {
        ...textNode,
        props: Object.freeze({ ...textNode.props, text: "after" }),
      },
    ]),
    revision: "2",
  });
  sourceNodeReads = 0;
  return {
    base: frozenBase,
    next,
    resetSourceNodeReads: () => {
      sourceNodeReads = 0;
    },
    sourceNodeReads: () => sourceNodeReads,
  };
}

function largeDeltaScene(): Readonly<{
  readonly base: SceneSnapshot;
  readonly next: SceneSnapshot;
}> {
  const template = textScene("before");
  const root = requireViewRoot(template);
  const textNode = requireTextNode(template);
  const childIds = Array.from({ length: 1_025 }, (_, index) => String(index + 2));
  const nodes = childIds.map((id, index) => ({
    ...textNode,
    id,
    props: { ...textNode.props, text: index === 0 ? "before" : `row ${id}` },
  }));
  const base = freezeScene({
    ...template,
    nodes: [{ ...root, children: childIds }, ...nodes],
  });
  const changedNodes = base.nodes.map((node) =>
    node.id === "2" && node.props.kind === "text"
      ? { ...node, props: { ...node.props, text: "after" } }
      : node,
  );
  const next = freezeScene({ ...base, baseRevision: "1", nodes: changedNodes, revision: "2" });
  return { base, next };
}

function requireRender(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(`unexpected render failure: ${result.error.code}`);
  return result.value;
}

function requireFailure(result: ReturnType<typeof renderScene>): ContractFailure {
  if (result.ok) throw new Error("expected a contract failure");
  return result.error;
}

type ContractFailure = Exclude<ReturnType<typeof renderScene>, { readonly ok: true }>["error"];

const invalidWrapperCandidates = [
  [
    "extra wrapper properties",
    (source: SceneSnapshot): SceneSnapshot => Object.freeze({ ...source, futureField: true }),
  ],
  [
    "accessor-backed wrapper properties",
    (source: SceneSnapshot): SceneSnapshot => {
      const candidate = { ...source };
      Object.defineProperty(candidate, "revision", {
        configurable: true,
        enumerable: true,
        get: () => "1",
      });
      return Object.freeze(candidate);
    },
  ],
  [
    "malformed wrapper revisions",
    (source: SceneSnapshot): SceneSnapshot => Object.freeze({ ...source, revision: "01" }),
  ],
  [
    "proxy wrapper traps",
    (source: SceneSnapshot): SceneSnapshot =>
      new Proxy(source, {
        ownKeys: () => {
          throw new Error("scene wrapper proxy trap");
        },
      }),
  ],
] as const;

const invalidDirtyWrapperCandidates = [
  [
    "extra wrapper properties",
    (source: SceneSnapshot): SceneSnapshot =>
      Object.freeze({ ...source, baseRevision: "1", futureField: true, revision: "2" }),
  ],
  [
    "accessor-backed wrapper properties",
    (source: SceneSnapshot): SceneSnapshot => {
      const candidate = { ...source, baseRevision: "1", revision: "2" };
      Object.defineProperty(candidate, "revision", {
        configurable: true,
        enumerable: true,
        get: () => "2",
      });
      return Object.freeze(candidate);
    },
  ],
  [
    "malformed wrapper revisions",
    (source: SceneSnapshot): SceneSnapshot =>
      Object.freeze({ ...source, baseRevision: "1", revision: "01" }),
  ],
  [
    "proxy wrapper traps",
    (source: SceneSnapshot): SceneSnapshot => {
      const target = Object.freeze({ ...source, baseRevision: "1", revision: "2" });
      return new Proxy(target, {
        ownKeys: () => {
          throw new Error("scene wrapper proxy trap");
        },
      });
    },
  ],
] as const;

function replaceText(scene: SceneSnapshot, text: string): void {
  const node = scene.nodes[1];
  if (node === undefined || node.props.kind !== "text")
    throw new Error("text scene node is missing");
  if (!Reflect.set(node.props, "text", text)) throw new Error("text scene node is immutable");
}

function freezeScene<T>(value: T, active = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object") return value;
  if (active.has(value)) return value;
  active.add(value);
  for (const child of Object.values(value)) freezeScene(child, active);
  return Object.freeze(value);
}

const fixedClock = (): number => 1;

describe("scene render cache", () => {
  it("reuses a complete immutable result for an unchanged render key", () => {
    const cache = createSceneRenderCache();
    const scene = textScene("stable");
    const options = { viewport: { columns: 20, rows: 4 } };

    const direct = requireRender(renderScene(scene, options));
    const first = cache.render(scene, options);
    const second = cache.render(scene, options);

    const firstValue = requireRender(first);
    const secondValue = requireRender(second);
    expect(firstValue).toEqual(direct);
    expect(secondValue).toEqual(firstValue);
    expect(secondValue).toBe(firstValue);
    expect(cache.size).toBe(1);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 1, misses: 1 });
  });

  it.each(invalidWrapperCandidates)(
    "matches uncached admission failures for %s",
    (_variant, makeCandidate) => {
      const cache = createSceneRenderCache();
      const source = freezeScene(textScene("stable"));
      const options = { viewport: { columns: 20, rows: 4 } };
      requireRender(cache.render(source, options));

      const candidate = makeCandidate(source);
      const uncachedError = requireFailure(renderScene(candidate, options));
      const cachedError = requireFailure(cache.render(candidate, options));
      expect(cachedError).toMatchObject({
        code: uncachedError.code,
        operation: uncachedError.operation,
      });
      expect(cache.stats).toMatchObject({ hits: 0, misses: 2 });
    },
  );

  it.each(invalidDirtyWrapperCandidates)(
    "falls back to complete admission for dirty hints with %s",
    (_variant, makeCandidate) => {
      const cache = createSceneRenderCache();
      const source = freezeScene(textScene("stable"));
      const options = { viewport: { columns: 20, rows: 4 } };
      requireRender(cache.render(source, options));

      const candidate = makeCandidate(source);
      const result = cache.render(candidate, {
        ...options,
        dirtyBaseRevision: "1",
        dirtyNodeIds: ["2"],
      });

      expect(result.ok).toBe(false);
      expect(cache.deltaStats).toEqual({ accepted: 0, rejected: 1 });
    },
  );

  it("reuses fixed-subtree geometry while rebuilding changed frame content", () => {
    const cache = createSceneRenderCache();
    const firstScene = fixedTextScene("before", "1");
    const nextScene = fixedTextScene("after", "2");
    const options = { viewport: { columns: 20, rows: 4 } };

    const first = requireRender(cache.render(firstScene, options));
    const next = requireRender(cache.render(nextScene, options));

    expect(next.layout).toBe(first.layout);
    expect(next.frame).not.toBe(first.frame);
    expect(next.frame.spans.map((span) => span.text).join("")).toContain("after");
    expect(next.frame.spans.map((span) => span.text).join("")).not.toContain("before");
    expect(cache.reuseStats).toEqual({ layoutHits: 1, layoutMisses: 1 });
  });

  it("retains immutable scene collections across revision-only updates", () => {
    const cache = createSceneRenderCache();
    const firstScene = freezeScene(textScene("stable"));
    const nextScene = Object.freeze({
      ...firstScene,
      baseRevision: "1",
      revision: "2",
    });
    const options = { viewport: { columns: 20, rows: 4 } };

    const first = requireRender(cache.render(firstScene, options));
    const next = requireRender(cache.render(nextScene, options));

    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 0, misses: 2 });
    expect(next.frame.sceneRevision).toBe("2");
    expect(next.layout).toBe(first.layout);
    expect(next.bindings).toBe(first.bindings);
    expect(next.commandTargets).toBe(first.commandTargets);
    expect(next.focusOrder).toBe(first.focusOrder);
    expect(next.focusScopes).toBe(first.focusScopes);
    expect(next.hitRegions).toBe(first.hitRegions);
    expect(next.parents).toBe(first.parents);
    expect(next.targets).toBe(first.targets);
    expect(next.accessibility.nodes).toBe(first.accessibility.nodes);
    expect(next.accessibility.textualProjection).toBe(first.accessibility.textualProjection);
  });

  it("patches one immutable subtree without rebuilding scene collections", () => {
    const cache = createSceneRenderCache();
    const firstScene = freezeScene(fixedTextScene("before", "1"));
    const root = requireViewRoot(firstScene);
    const textNode = requireTextNode(firstScene);
    const changedTextNode = Object.freeze({
      ...textNode,
      props: Object.freeze({ ...textNode.props, text: "after" }),
    });
    const nextScene = freezeScene({
      ...firstScene,
      baseRevision: "1",
      nodes: Object.freeze([root, changedTextNode]),
      revision: "2",
    });
    const options = { viewport: { columns: 20, rows: 4 } };

    const first = requireRender(cache.render(firstScene, options));
    const next = requireRender(cache.render(nextScene, options));

    expect(next.frame.spans.map((span) => span.text).join("")).toContain("after");
    expect(next.layout).toBe(first.layout);
    expect(next.bindings).toBe(first.bindings);
    expect(next.commandTargets).toBe(first.commandTargets);
    expect(next.hitRegions).toBe(first.hitRegions);
    expect(next.targets).toBe(first.targets);
    expect(cache.reuseStats).toEqual({ layoutHits: 1, layoutMisses: 1 });
  });

  it("accepts a bounded dirty hint without re-admitting the complete scene", () => {
    const cache = createSceneRenderCache();
    const firstScene = freezeScene(fixedTextScene("before", "1"));
    const root = requireViewRoot(firstScene);
    const textNode = requireTextNode(firstScene);
    const changedTextNode = Object.freeze({
      ...textNode,
      props: Object.freeze({ ...textNode.props, text: "after" }),
    });
    const nextScene = freezeScene({
      ...firstScene,
      baseRevision: "1",
      nodes: Object.freeze([root, changedTextNode]),
      revision: "2",
    });
    const options = { viewport: { columns: 20, rows: 4 } };

    const first = requireRender(cache.render(firstScene, options));
    const next = requireRender(
      cache.render(nextScene, {
        ...options,
        dirtyBaseRevision: "1",
        dirtyNodeIds: ["2"],
      }),
    );

    expect(cache.deltaStats).toEqual({ accepted: 1, rejected: 0 });
    expect(next.layout).toBe(first.layout);
    expect(next.hitRegions).toBe(first.hitRegions);
    expect(next.accessibility.nodes).not.toBe(first.accessibility.nodes);
    expect(next.frame.spans.map((span) => span.text).join("")).toContain("after");
    expect(next.accessibility).toEqual(
      requireRender(renderScene(nextScene, options)).accessibility,
    );
  });

  it("keeps the reusable layout lineage across sequential dirty deltas", () => {
    const cache = createSceneRenderCache();
    const options = { viewport: { columns: 20, rows: 4 } };
    let scene = freezeScene(fixedTextScene("before", "1"));
    const first = requireRender(cache.render(scene, options));
    const layouts = [first.layout];

    for (const [revision, text] of [
      ["2", "after one"],
      ["3", "after two"],
      ["4", "after three"],
    ] as const) {
      const next = changedFixedTextScene(scene, text, revision);
      const rendered = requireRender(
        cache.render(next, {
          ...options,
          dirtyBaseRevision: scene.revision,
          dirtyNodeIds: ["2"],
        }),
      );
      layouts.push(rendered.layout);
      expect(rendered.frame.spans.map((span) => span.text).join("")).toContain(text);
      scene = next;
    }

    expect(layouts[1]).toBe(layouts[0]);
    expect(layouts[2]).toBe(layouts[0]);
    expect(layouts[3]).toBe(layouts[0]);
    expect(cache.deltaStats).toEqual({ accepted: 3, rejected: 0 });
    expect(cache.reuseStats).toEqual({ layoutHits: 3, layoutMisses: 1 });
  });

  it("rejects action IDs duplicated across dirty nodes", () => {
    const cache = createSceneRenderCache();
    const base = actionScene("10", "11", "1", null);
    const first = requireRender(cache.render(base, { viewport: { columns: 20, rows: 4 } }));
    expect(first.bindings.map((binding) => binding.actionId)).toEqual([10n, 11n]);

    const root = requireViewRoot(base);
    const firstNode = requireTextNode(base);
    const secondNode = requireTextNodeAt(base, 2);
    const duplicate = freezeScene({
      ...base,
      baseRevision: "1",
      nodes: [
        root,
        { ...firstNode, bindings: [actionBinding("12")] },
        { ...secondNode, bindings: [actionBinding("12")] },
      ],
      revision: "2",
    });
    const next = cache.render(duplicate, {
      dirtyBaseRevision: "1",
      dirtyNodeIds: ["2", "3"],
      viewport: { columns: 20, rows: 4 },
    });

    expect(next.ok).toBe(false);
    expect(cache.deltaStats).toEqual({ accepted: 0, rejected: 1 });
  });

  it("admits a near-limit binding delta without quadratic action lookup", () => {
    const cache = createSceneRenderCache();
    const { base, next } = manyBindingDeltaScene(65_536);
    const options = { viewport: { columns: 20, rows: 4 } };

    requireRender(cache.render(base, options));
    const rendered = requireRender(
      cache.render(next, {
        ...options,
        dirtyBaseRevision: "1",
        dirtyNodeIds: ["2"],
      }),
    );

    expect(rendered.frame.spans.map((span) => span.text).join("")).toContain("after");
    expect(rendered.bindings).toHaveLength(65_536);
    expect(cache.deltaStats).toEqual({ accepted: 1, rejected: 0 });
  }, 30_000);

  it("uses indexed dirty-node admission with bounded source access", () => {
    const cache = createSceneRenderCache();
    const { base, next, resetSourceNodeReads, sourceNodeReads } = indexedDeltaScene();
    const options = { viewport: { columns: 20, rows: 4 } };

    requireRender(cache.render(base, options));
    resetSourceNodeReads();
    const rendered = requireRender(
      cache.render(next, {
        ...options,
        dirtyBaseRevision: "1",
        dirtyNodeIds: ["2"],
      }),
    );

    expect(rendered.frame.spans.map((span) => span.text).join("")).toContain("after");
    expect(sourceNodeReads()).toBeLessThanOrEqual(7);
    expect(cache.deltaStats).toEqual({ accepted: 1, rejected: 0 });
  });

  it("falls back to complete admission beyond the bounded source proof", () => {
    const cache = createSceneRenderCache();
    const { base, next } = largeDeltaScene();
    const options = { viewport: { columns: 20, rows: 4 } };

    requireRender(cache.render(base, options));
    const rendered = requireRender(
      cache.render(next, {
        ...options,
        dirtyBaseRevision: "1",
        dirtyNodeIds: ["2"],
      }),
    );

    expect(rendered.frame.spans.map((span) => span.text).join("")).toContain("after");
    expect(cache.deltaStats).toEqual({ accepted: 0, rejected: 1 });
  });

  it("invalidates retained geometry on structural and viewport changes", () => {
    const cache = createSceneRenderCache();
    const firstScene = fixedTextScene("stable", "1");
    const options = { viewport: { columns: 20, rows: 4 } };

    requireRender(cache.render(firstScene, options));
    const resized = requireRender(cache.render(firstScene, { viewport: { columns: 21, rows: 4 } }));
    const changed = fixedTextScene("stable", "2");
    const changedRoot = requireViewRoot(changed);
    const structural = requireRender(
      cache.render(
        {
          ...changed,
          nodes: [{ ...changedRoot, children: [] }],
        },
        options,
      ),
    );

    expect(resized.layout).not.toBe(requireRender(cache.render(firstScene, options)).layout);
    expect(structural.layout).not.toBe(resized.layout);
    expect(cache.reuseStats).toEqual({ layoutHits: 0, layoutMisses: 3 });
  });

  it("re-admits caller mutations instead of returning a stale frame", () => {
    const cache = createSceneRenderCache();
    const scene = textScene("before");
    const options = { viewport: { columns: 20, rows: 4 } };

    const before = requireRender(cache.render(scene, options));
    replaceText(scene, "after");
    const after = requireRender(cache.render(scene, options));

    expect(before).not.toBe(after);
    expect(after.frame.spans.map((span) => span.text).join("")).toContain("after");
    expect(after.frame.spans.map((span) => span.text).join("")).not.toContain("before");
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 0, misses: 2 });
  });

  it("keys viewport, focus, selection, style environment, theme, and frame identity", () => {
    const cache = createSceneRenderCache();
    const scene = textScene("stable");

    const baseline = requireRender(cache.render(scene, { viewport: { columns: 20, rows: 4 } }));
    const focused = requireRender(
      cache.render(scene, {
        focusedNodeId: "1",
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const selected = requireRender(
      cache.render(scene, {
        inputSelection: { cursor: 1 },
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const resized = requireRender(cache.render(scene, { viewport: { columns: 21, rows: 4 } }));
    const noColor = requireRender(
      cache.render(scene, {
        styleEnvironment: { noColor: true },
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const explicitFrame = requireRender(
      cache.render(scene, { frameId: "99", viewport: { columns: 20, rows: 4 } }),
    );

    expect(focused).not.toBe(baseline);
    expect(selected).not.toBe(baseline);
    expect(resized).not.toBe(baseline);
    expect(noColor).not.toBe(baseline);
    expect(explicitFrame).not.toBe(baseline);
    expect(cache.stats.hits).toBe(0);
    expect(cache.stats.misses).toBe(6);
  });

  it("bypasses reuse for diagnostics and custom-surface registrations", () => {
    const cache = createSceneRenderCache();
    const scene = textScene("stable");
    const measured = requireRender(
      cache.render(scene, { metrics: { now: fixedClock }, viewport: { columns: 20, rows: 4 } }),
    );
    expect(measured.metrics).toBeDefined();
    const normal = requireRender(cache.render(scene, { viewport: { columns: 20, rows: 4 } }));
    expect(normal).not.toBe(measured);
    expect(cache.stats).toEqual({ bypasses: 1, evictions: 0, hits: 0, misses: 1 });
  });

  it("clears retained frames while keeping cumulative lifecycle statistics", () => {
    const cache = createSceneRenderCache({ maxEntries: 1 });
    const scene = textScene("clear me");
    const options = { viewport: { columns: 20, rows: 4 } };

    const first = requireRender(cache.render(scene, options));
    const reused = requireRender(cache.render(scene, options));
    expect(reused).toBe(first);
    expect(cache.size).toBe(1);
    expect(cache.weight).toBeGreaterThan(0);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.weight).toBe(0);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 1, misses: 1 });

    const afterClear = requireRender(cache.render(scene, options));
    expect(afterClear).not.toBe(first);
    expect(cache.size).toBe(1);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 1, misses: 2 });
  });

  it("keeps repeated renders bounded and reuses one immutable result", () => {
    const cache = createSceneRenderCache({ maxEntries: 2 });
    const scene = textScene("steady state");
    const options = { viewport: { columns: 80, rows: 24 } };
    const results: SceneRenderResult[] = [];

    for (let attempt = 0; attempt < 512; attempt += 1) {
      const rendered = requireRender(cache.render(scene, options));
      results.push(rendered);
      expect(cache.size).toBeLessThanOrEqual(cache.maxEntries);
    }

    expect(new Set(results).size).toBe(1);
    expect(cache.size).toBe(1);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 0, hits: 511, misses: 1 });
  });

  it("bounds long streams by retained cell and byte weight", () => {
    const cache = createSceneRenderCache({ maxEntries: 128, maxWeight: 8_192 });
    const scene = freezeScene(textScene("stream"));
    for (let attempt = 0; attempt < 512; attempt += 1) {
      requireRender(
        cache.render(scene, {
          frameId: String(attempt),
          viewport: { columns: 20, rows: 4 },
        }),
      );
    }

    expect(cache.size).toBeLessThanOrEqual(cache.maxEntries);
    expect(cache.weight).toBeLessThanOrEqual(cache.maxWeight);
    expect(cache.stats.evictions).toBeGreaterThan(0);
  });

  it("evicts least-recently-used entries at the configured bound", () => {
    const cache = createSceneRenderCache({ maxEntries: 2 });
    const scene = textScene("stable");

    requireRender(cache.render(scene, { viewport: { columns: 20, rows: 4 } }));
    requireRender(cache.render(scene, { viewport: { columns: 21, rows: 4 } }));
    requireRender(cache.render(scene, { viewport: { columns: 20, rows: 4 } }));
    requireRender(cache.render(scene, { viewport: { columns: 22, rows: 4 } }));
    requireRender(cache.render(scene, { viewport: { columns: 21, rows: 4 } }));

    expect(cache.size).toBe(2);
    expect(cache.stats).toEqual({ bypasses: 0, evictions: 2, hits: 1, misses: 4 });
  });

  it("rejects unbounded cache configuration", () => {
    expect(() => createSceneRenderCache({ maxEntries: 0 })).toThrow(RangeError);
    expect(() => createSceneRenderCache({ maxEntries: MAX_SAFE_ENTRIES + 1 })).toThrow(RangeError);
    expect(() => createSceneRenderCache({ maxWeight: 0 })).toThrow(RangeError);
    expect(() => createSceneRenderCache({ maxWeight: 1_073_741_825 })).toThrow(RangeError);
  });
});

const MAX_SAFE_ENTRIES = 1_024;
