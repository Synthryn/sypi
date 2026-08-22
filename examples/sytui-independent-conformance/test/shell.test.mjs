import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createShellDemo } from "../dist/shell.js";

function requireSuccess(result) {
  assert.equal(result.ok, true);
  return result.value;
}

function findHitRegion(rendered, targetId) {
  const nodes = new Map(rendered.scene.nodes.map((node) => [node.id.toString(), node]));
  const pending = [targetId.toString()];
  const visited = new Set();
  while (pending.length > 0) {
    const nodeId = pending.shift();
    if (nodeId === undefined || visited.has(nodeId)) continue;
    visited.add(nodeId);
    const region = rendered.hitRegions.find(
      (candidate) =>
        candidate.targetId === BigInt(nodeId) &&
        candidate.rect.width > 0 &&
        candidate.rect.height > 0,
    );
    if (region !== undefined) return region;
    const node = nodes.get(nodeId);
    if (node !== undefined) pending.push(...node.children.map((childId) => childId.toString()));
  }
  return undefined;
}

function findExactHitRegion(rendered, targetId) {
  return rendered.hitRegions.find(
    (candidate) =>
      candidate.targetId === BigInt(targetId) &&
      candidate.rect.width > 0 &&
      candidate.rect.height > 0,
  );
}

function assertCursorInsertion(rendered, inputRegion, width, previousKind) {
  const { frame } = rendered;
  assert.deepEqual(frame.cursor, {
    column: inputRegion.rect.column + width,
    row: inputRegion.rect.row,
    shape: "bar",
    visible: true,
  });
  const cursorCell = frame.cells[frame.cursor.row * frame.columns + frame.cursor.column];
  assert.equal(cursorCell?.kind, "head");
  const cursorSpan = frame.spans.find((span) => span.id === cursorCell?.spanId);
  assert.ok(cursorSpan);
  assert.equal(cursorSpan.text.trim(), "");
  if (previousKind !== undefined) {
    const previousCell = frame.cells[frame.cursor.row * frame.columns + frame.cursor.column - 1];
    assert.equal(previousCell?.kind, previousKind);
  }
}

function visibleInputSpans(rendered) {
  const placement = rendered.layout.placements.find(
    (candidate) => candidate.id === rendered.targets.search,
  );
  assert.ok(placement);
  assert.ok(placement.clippedRect);
  const { x, width } = placement.clippedRect;
  return rendered.frame.spans.filter(
    (span) =>
      span.row === placement.rect.y &&
      span.startColumn >= x &&
      span.startColumn < x + width &&
      span.sourceStart !== null &&
      span.sourceEnd !== null,
  );
}

function findAccessibilityNode(rendered, targetId) {
  return rendered.accessibility.nodes.find((node) => node.id.toString() === targetId.toString());
}

function findAccessibilityByName(rendered, name) {
  return rendered.accessibility.nodes.find((node) => node.name === name);
}

function findAccessibilityRegion(rendered, name) {
  return rendered.accessibility.nodes.find((node) => node.name === name && node.role === "region");
}

function findSceneText(rendered, text) {
  for (const node of rendered.scene.nodes) {
    if (node.props.kind === "text" && node.props.text === text) return node;
  }
  return undefined;
}

function isVisibleRegion(region) {
  return region.visible && region.rect.width > 0 && region.rect.height > 0;
}

function assertViewportLayout(rendered, columns) {
  assert.equal(rendered.mode, viewportMode(columns));
  const expectedText = viewportText(columns);
  assert.ok(rendered.lines.some((line) => line.includes(expectedText.primary)));
  assert.ok(rendered.lines.some((line) => line.includes(expectedText.secondary)));
}

function viewportMode(columns) {
  if (columns < 40) return "stacked";
  return "split";
}

function viewportText(columns) {
  if (columns < 40) return { primary: "files", secondary: "overview" };
  return { primary: "explorer", secondary: "workspace overview" };
}

function findOpenRunNode(rendered) {
  return rendered.scene.nodes.find(
    (node) =>
      node.bindings.some((binding) => binding.commandId === "shell.dialog.open") &&
      node.semantics?.name === "open run",
  );
}

async function activateSemantic(app, name) {
  const rendered = requireSuccess(app.render({ columns: 80, rows: 24 }));
  const node =
    rendered.scene.nodes.find(
      (candidate) =>
        candidate.semantics?.name === name || candidate.semantics?.name === `row ${name}`,
    ) ??
    rendered.scene.nodes.find(
      (candidate) =>
        candidate.semantics?.name?.startsWith("row ") &&
        candidate.children.some((childId) =>
          rendered.scene.nodes.some(
            (child) =>
              child.id === childId && child.props.kind === "text" && child.props.text === name,
          ),
        ),
    );
  assert.ok(node);
  const region = findExactHitRegion(rendered, node.id);
  assert.ok(region);
  for (const action of ["press", "release"]) {
    requireSuccess(
      await app.dispatchTerminal({
        type: "mouse",
        action,
        button: "primary",
        column: region.rect.column,
        row: region.rect.row,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    );
  }
}

describe("independent SyTUI shell demo", () => {
  test("publishes explicit style capabilities without rewriting authored Unicode", () => {
    const app = createShellDemo({ styleEnvironment: { ascii: true, noColor: true } });
    const rendered = requireSuccess(app.render({ columns: 80, rows: 24 }));

    assert.deepEqual(rendered.styleEnvironment, {
      ascii: true,
      colorDepth: "monochrome",
      colorScheme: "dark",
      mouse: false,
      noColor: true,
      reducedMotion: false,
    });
    assert.ok(rendered.lines.some((line) => line.includes("·")));
    assert.deepEqual(
      [...new Set(rendered.frame.styles.map((style) => `${style.foreground}:${style.background}`))],
      ["default:default"],
    );
  });

  test("renders the canonical scene and frame at terminal widths", () => {
    const app = createShellDemo();
    for (const columns of [20, 40, 80, 120]) {
      const rendered = requireSuccess(app.render({ columns, rows: 24 }));
      assert.equal(rendered.frame.columns, columns);
      assert.equal(rendered.frame.rows, 24);
      assert.equal(rendered.scene.spec.contractId, "sytui.core");
      assert.ok(rendered.frame.spans.length > 0);
      assert.ok(rendered.hitRegions.length > 0);
      assert.ok(rendered.accessibility.nodes.length > 0);
      assert.ok(rendered.lines.every((line) => line.length <= columns));
      assertViewportLayout(rendered, columns);
    }
    const split = requireSuccess(createShellDemo().render({ columns: 40, rows: 24 }));
    assert.ok(!split.lines.some((line) => line.includes("componentsfilter")));
    assert.ok(!split.lines.some((line) => line.includes("workspacetabs")));
  });

  test("renders empty, loading, and failure states through the public TSX consumer", () => {
    const states = [
      { kind: "empty", message: "no jobs yet", role: "status" },
      { kind: "loading", message: "loading jobs", role: "progressbar" },
      { kind: "failure", message: "jobs unavailable", retryLabel: "retry", role: "status" },
    ];
    for (const dataState of states) {
      const app = createShellDemo({ dataState });
      for (const viewport of [
        { columns: 20, rows: 12 },
        { columns: 40, rows: 24 },
        { columns: 80, rows: 24 },
        { columns: 120, rows: 24 },
      ]) {
        const rendered = requireSuccess(app.render(viewport));
        assert.ok(rendered.lines.some((line) => line.includes(dataState.message)));
        assert.ok(rendered.lines.every((line) => line.length <= viewport.columns));
        const stateNode = findAccessibilityByName(rendered, `${dataState.kind} jobs`);
        assert.ok(stateNode, `${dataState.kind} state has accessibility metadata`);
        assert.equal(stateNode.role, dataState.role);
        assert.equal(stateNode.value, dataState.message);
      }
    }
  });

  test("publishes a keyboard legend and expands focus help with the active target", async () => {
    const app = createShellDemo();
    const initial = requireSuccess(app.render({ columns: 20, rows: 12 }));
    const initialLegend = findAccessibilityByName(initial, "keyboard legend");
    const initialHelp = findAccessibilityByName(initial, "focus help");
    const initialWorkspace = findAccessibilityRegion(initial, "workspace");
    assert.ok(initialLegend);
    assert.equal(initialLegend.value, "tab 1-3 / filter");
    assert.ok(initialHelp);
    assert.match(initialHelp.value, /views focused/u);
    assert.ok(initialWorkspace);
    assert.equal(initialWorkspace.state.expanded, true);

    requireSuccess(await app.dispatch("search", { kind: "keyboard", key: "/" }));
    const focused = requireSuccess(app.render({ columns: 20, rows: 12 }));
    const focusedHelp = findAccessibilityByName(focused, "focus help");
    assert.ok(focusedHelp);
    assert.match(focusedHelp.value, /filter focused/u);
    assert.notEqual(focusedHelp.value, initialHelp.value);
    assert.ok(focused.lines.some((line) => line.includes("filter focused")));
    assert.ok(focused.lines.every((line) => line.length <= 20));

    requireSuccess(await app.dispatch("sidebar", { kind: "keyboard", key: "ArrowDown" }));
    const sidebar = requireSuccess(app.render({ columns: 20, rows: 12 }));
    const sidebarWorkspace = findAccessibilityRegion(sidebar, "workspace");
    assert.ok(sidebarWorkspace);
    assert.equal(sidebarWorkspace.state.expanded, false);
  });

  test("publishes data-state transitions without rebuilding interaction topology", () => {
    const app = createShellDemo({ dataState: { kind: "loading", message: "loading jobs" } });
    const loading = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const loadingTargets = loading.targets;
    const ready = requireSuccess(app.setDataState({ kind: "ready" }));
    assert.equal(app.snapshot().dataState.kind, "ready");
    assert.deepEqual(ready.targets, loadingTargets);
    assert.ok(ready.lines.some((line) => line.includes("jobs: build ready")));
  });

  test("routes keyboard and pointer actions through the shared registry", async () => {
    const app = createShellDemo();
    const keyboard = requireSuccess(
      await app.dispatch("sidebar", { kind: "keyboard", key: "ArrowDown" }),
    );
    assert.equal(keyboard.inputRoute, "keyboard");
    assert.equal(app.snapshot().sidebarIndex, 1);
    const pointer = requireSuccess(
      await app.dispatch("sidebar", { kind: "pointer", gesture: "activate", button: "primary" }),
    );
    assert.equal(pointer.inputRoute, "pointer");
    assert.equal(pointer.commandId, "shell.sidebar.activate");
  });

  test("keeps keyboard and mouse activation on the same stateful routes", async () => {
    const keyboard = createShellDemo();
    requireSuccess(await keyboard.dispatch("sidebar", { kind: "keyboard", key: "Space" }));
    assert.equal(keyboard.snapshot().target, "sidebar");

    const pointer = createShellDemo();
    const rendered = requireSuccess(pointer.render({ columns: 80, rows: 24 }));
    const tabs = findExactHitRegion(rendered, rendered.targets.tabs);
    assert.ok(tabs);
    for (const action of ["press", "release"]) {
      requireSuccess(
        await pointer.dispatchTerminal({
          type: "mouse",
          action,
          button: "primary",
          column: tabs.rect.column,
          row: tabs.rect.row,
          delta: 0,
          modifiers: [],
          routeGeneration: "0",
        }),
      );
    }
    assert.equal(pointer.snapshot().target, "tabs");
    assert.equal(pointer.snapshot().focusedNodeId, rendered.targets.tabs);
  });

  test("selects indexed sidebar, tab, and job targets with equivalent state", async () => {
    const keyboardSidebar = createShellDemo();
    requireSuccess(await keyboardSidebar.dispatch("sidebar", { kind: "keyboard", key: "down" }));
    requireSuccess(await keyboardSidebar.dispatch("sidebar", { kind: "keyboard", key: "down" }));
    const pointerSidebar = createShellDemo();
    await activateSemantic(pointerSidebar, "docs");
    assert.deepEqual(
      {
        target: keyboardSidebar.snapshot().target,
        index: keyboardSidebar.snapshot().sidebarIndex,
      },
      { target: pointerSidebar.snapshot().target, index: pointerSidebar.snapshot().sidebarIndex },
    );

    const keyboardTabs = createShellDemo();
    requireSuccess(await keyboardTabs.dispatch("tabs", { kind: "keyboard", key: "3" }));
    const pointerTabs = createShellDemo();
    await activateSemantic(pointerTabs, "output");
    assert.deepEqual(
      { target: keyboardTabs.snapshot().target, index: keyboardTabs.snapshot().tabIndex },
      { target: pointerTabs.snapshot().target, index: pointerTabs.snapshot().tabIndex },
    );

    const keyboardJobs = createShellDemo();
    requireSuccess(await keyboardJobs.dispatch("jobs", { kind: "keyboard", key: "3" }));
    const pointerJobs = createShellDemo();
    await activateSemantic(pointerJobs, "release queued");
    assert.deepEqual(
      { target: keyboardJobs.snapshot().target, index: keyboardJobs.snapshot().jobOffset },
      { target: pointerJobs.snapshot().target, index: pointerJobs.snapshot().jobOffset },
    );
  });

  test("keeps navbar page selection on the shared keyboard route", async () => {
    const app = createShellDemo();
    const selected = requireSuccess(await app.dispatch("navbar", { kind: "keyboard", key: "2" }));
    assert.equal(selected.commandId, "shell.nav.select.1");
    assert.equal(app.snapshot().navbarIndex, 1);
    assert.equal(app.snapshot().target, "navbar");

    requireSuccess(await app.dispatch("navbar", { kind: "keyboard", key: "ArrowRight" }));
    assert.equal(app.snapshot().navbarIndex, 2);
    assert.equal(app.snapshot().target, "navbar");
  });

  test("keeps focus traversal limited to visible rendered targets", () => {
    for (const viewport of [
      { columns: 20, rows: 1 },
      { columns: 20, rows: 3 },
      { columns: 40, rows: 4 },
    ]) {
      const rendered = requireSuccess(createShellDemo().render(viewport));
      const visibleIds = new Set(
        rendered.hitRegions.filter(isVisibleRegion).map((region) => region.targetId.toString()),
      );
      for (const nodeId of rendered.focusableNodeIds) assert.ok(visibleIds.has(nodeId));
      assert.deepEqual(rendered.artifacts.focusOrder, rendered.focusableNodeIds.map(BigInt));
    }
  });

  test("keeps direct keyboard shortcuts distinct from text input", async () => {
    const app = createShellDemo();
    const shortcut = requireSuccess(await app.dispatch("search", { kind: "keyboard", key: "/" }));
    assert.equal(shortcut.commandId, "shell.search.focus");
    assert.equal(shortcut.inputRoute, "keyboard");
    assert.equal(app.snapshot().searchValue, "");

    const typed = requireSuccess(await app.dispatch("search", { kind: "keyboard", key: "r" }));
    assert.equal(typed.commandId, "input.insert");
    assert.equal(typed.inputRoute, "text");
    assert.equal(app.snapshot().searchValue, "r");

    const modified = await app.dispatch("search", {
      kind: "keyboard",
      key: "q",
      modifiers: ["control"],
    });
    assert.equal(modified.ok, false);
    assert.equal(modified.error?.code, "action-not-found");
    assert.equal(app.snapshot().searchValue, "r");
  });

  test("keeps expected inert terminal events side-effect free", async () => {
    const app = createShellDemo();
    requireSuccess(app.render({ columns: 80, rows: 24 }));
    const initial = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const snapshot = app.snapshot();
    const result = requireSuccess(
      await app.dispatchTerminal({
        type: "reply",
        kind: "csi",
        command: "device-status",
        payload: "",
        routeGeneration: "0",
      }),
    );
    assert.equal(result.route, "ignored");
    assert.equal(result.handled, false);
    assert.deepEqual(result.render.lines, initial.lines);
    assert.equal(result.render.scene.semanticHash, initial.scene.semanticHash);
    assert.deepEqual(app.snapshot(), snapshot);
  });

  test("rejects malformed terminal events with a user-facing error state", async () => {
    const app = createShellDemo();
    const result = await app.dispatchTerminal({ type: "unknown", routeGeneration: "0" });
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "action-invalid-input");
    assert.equal(app.snapshot().statusMessage, "shell: input rejected");
  });

  test("does not mutate the active target when modal text is inert", async () => {
    const app = createShellDemo();
    const before = app.snapshot();
    const result = await app.dispatch("dialog", { kind: "keyboard", key: "n" });
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "action-invalid-input");
    assert.equal(app.snapshot().target, before.target);
    assert.equal(app.snapshot().modalValue, before.modalValue);
    assert.equal(app.snapshot().statusMessage, "shell: input rejected");
  });

  test("bounds text by Unicode code points without half-accepting input", () => {
    const app = createShellDemo();
    const accepted = app.dispatchText("search", "😀".repeat(256));
    assert.equal(accepted.ok, true);
    assert.equal(Array.from(app.snapshot().searchValue).length, 256);

    const rejected = app.dispatchText("search", "x");
    assert.equal(rejected.ok, false);
    assert.equal(rejected.error?.code, "action-invalid-input");
    assert.equal(Array.from(app.snapshot().searchValue).length, 256);
    assert.equal(app.snapshot().statusMessage, "shell: input rejected");
  });

  test("treats backspace on an empty field as inert", async () => {
    const app = createShellDemo();
    requireSuccess(await app.dispatch("search", { kind: "keyboard", key: "/" }));
    requireSuccess(app.render({ columns: 80, rows: 24 }));
    const initial = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const before = app.snapshot();
    const result = requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Backspace",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(result.handled, false);
    assert.deepEqual(result.render.lines, initial.lines);
    assert.equal(result.render.scene.semanticHash, initial.scene.semanticHash);
    assert.equal(app.snapshot().searchValue, "");
    assert.equal(app.snapshot().revision, before.revision);
  });

  test("filters jobs live and clears the query with the keyboard", async () => {
    const app = createShellDemo();
    requireSuccess(app.dispatchText("search", "test"));
    let rendered = requireSuccess(app.render({ columns: 80, rows: 24 }));
    assert.ok(rendered.lines.some((line) => line.includes("tests running")));
    assert.ok(!rendered.lines.some((line) => line.includes("jobs: build ready")));
    assert.equal(app.snapshot().jobOffset, 0);

    requireSuccess(await app.dispatch("search", { kind: "keyboard", key: "Escape" }));
    requireSuccess(app.dispatchText("search", "zzz"));
    rendered = requireSuccess(app.render({ columns: 80, rows: 24 }));
    assert.ok(rendered.lines.some((line) => line.includes('no jobs match "zzz"')));
    requireSuccess(await app.dispatch("search", { kind: "keyboard", key: "Escape" }));
    assert.equal(app.snapshot().searchValue, "");
    assert.ok(
      requireSuccess(app.render({ columns: 80, rows: 24 })).lines.some((line) =>
        line.includes("jobs: build ready"),
      ),
    );
  });

  test("submits the run modal from keyboard and pointer controls", async () => {
    const keyboard = createShellDemo();
    requireSuccess(await keyboard.openModal());
    const submitted = requireSuccess(
      await keyboard.dispatch("dialog", { kind: "keyboard", key: "Enter" }),
    );
    assert.equal(submitted.commandId, "shell.dialog.submit");
    assert.equal(keyboard.snapshot().dialogOpen, false);
    assert.equal(keyboard.snapshot().statusMessage, "run queued without a note");

    const pointer = createShellDemo();
    requireSuccess(await pointer.openModal());
    const modal = requireSuccess(pointer.render({ columns: 80, rows: 24 }));
    const queue = modal.scene.nodes.find((node) => node.semantics?.name === "queue run");
    assert.ok(queue);
    const region = findExactHitRegion(modal, queue.id);
    assert.ok(region);
    for (const action of ["press", "release"]) {
      requireSuccess(
        await pointer.dispatchTerminal({
          type: "mouse",
          action,
          button: "primary",
          column: region.rect.column,
          row: region.rect.row,
          delta: 0,
          modifiers: [],
          routeGeneration: "0",
        }),
      );
    }
    assert.equal(pointer.snapshot().dialogOpen, false);
    assert.equal(pointer.snapshot().statusMessage, "run queued without a note");
  });

  test("moves focus through root scope and traps Tab in the modal scope", async () => {
    const app = createShellDemo();
    const initial = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const openRun = initial.scene.nodes.find((node) => node.semantics?.name === "open run");
    assert.ok(openRun);
    assert.equal(app.snapshot().focusedNodeId, initial.targets.tabs);

    requireSuccess(
      await app.dispatchTerminal({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    );
    assert.equal(app.snapshot().focusedNodeId, initial.targets.search);
    requireSuccess(
      await app.dispatchTerminal({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    );
    assert.equal(app.snapshot().focusedNodeId, initial.targets.jobs);
    requireSuccess(
      await app.dispatchTerminal({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    );
    assert.equal(app.snapshot().focusedNodeId, initial.targets.navbar);
    requireSuccess(
      await app.dispatchTerminal({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    );
    assert.equal(app.snapshot().focusedNodeId, openRun.id);
    requireSuccess(
      await app.dispatchTerminal({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    );
    assert.equal(app.snapshot().focusedNodeId, initial.targets.sidebar);
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Backtab",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().focusedNodeId, openRun.id);
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Backtab",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().focusedNodeId, initial.targets.navbar);
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Backtab",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().focusedNodeId, initial.targets.jobs);
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Backtab",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().focusedNodeId, initial.targets.search);
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Backtab",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().focusedNodeId, initial.targets.tabs);

    requireSuccess(await app.openModal());
    const modal = app.snapshot().focusedNodeId;
    assert.equal(modal, initial.targets.dialog);
    requireSuccess(
      await app.dispatchTerminal({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    );
    assert.equal(app.snapshot().focusedNodeId, modal);
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Backtab",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().focusedNodeId, modal);
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Escape",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().dialogOpen, false);
    assert.equal(app.snapshot().focusedNodeId, initial.targets.tabs);
  });

  test("rerenders input state through the authored UI tree", () => {
    const app = createShellDemo();
    requireSuccess(app.dispatchText("search", "r"));
    const rendered = requireSuccess(app.render({ columns: 80, rows: 24 }));
    assert.equal(app.snapshot().searchValue, "r");
    assert.ok(rendered.scene.nodes.some((node) => node.props.value === "r"));
    assert.ok(rendered.lines.some((line) => line.includes("r")));
  });

  test("keeps accessibility values and states synchronized with rerenders", async () => {
    const app = createShellDemo();
    const initial = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const search = findAccessibilityNode(initial, initial.targets.search);
    const dialog = findAccessibilityNode(initial, initial.targets.dialog);
    assert.ok(search);
    assert.equal(dialog, undefined);
    assert.equal(search.value, "");

    requireSuccess(app.dispatchText("search", "r"));
    const updated = requireSuccess(app.render({ columns: 20, rows: 12 }));
    const updatedSearch = findAccessibilityNode(updated, updated.targets.search);
    assert.ok(updatedSearch);
    assert.equal(updatedSearch.value, "r");
    assert.equal(app.snapshot().focusedNodeId, updated.targets.search);
    assert.equal(updated.mode, "stacked");

    requireSuccess(await app.openModal());
    const modal = requireSuccess(app.render({ columns: 40, rows: 12 }));
    const openDialog = findAccessibilityNode(modal, modal.targets.dialog);
    assert.ok(openDialog);
    assert.equal(openDialog.value, "r");
    assert.equal(openDialog.state.disabled, false);
    assert.equal(openDialog.state.expanded, true);
    assert.ok(modal.accessibilityView.lines.some((line) => line.includes("run details")));
  });

  test("does not publish hidden dialog semantics at any required width", () => {
    const app = createShellDemo();
    for (const columns of [20, 40, 80, 120]) {
      const rendered = requireSuccess(app.render({ columns, rows: 12 }));
      assert.equal(
        rendered.accessibility.nodes.some((node) => node.role === "dialog"),
        false,
        `${columns}-column closed dialog is absent from accessibility`,
      );
      assert.equal(
        rendered.scene.nodes.some((node) => node.semantics?.role === "dialog"),
        false,
        `${columns}-column closed dialog has no scene semantics`,
      );
      assert.equal(rendered.focusableNodeIds.includes(rendered.targets.dialog), false);
    }
  });

  test("reconciles the output tab when resizing to a narrow viewport", async () => {
    const app = createShellDemo();
    requireSuccess(await app.dispatch("tabs", { kind: "keyboard", key: "3" }));
    assert.equal(app.snapshot().tabIndex, 2);
    const narrow = requireSuccess(app.render({ columns: 60, rows: 24 }));
    assert.equal(app.snapshot().tabIndex, 1);
    const views = findAccessibilityNode(narrow, narrow.targets.tabs);
    assert.ok(views);
    assert.equal(views.value, "activity");
    const activityView = findSceneText(narrow, "activity view");
    const outputView = findSceneText(narrow, "output view");
    assert.notEqual(activityView, undefined);
    assert.equal(outputView, undefined);
  });

  test("restores focus to the modal invoker after keyboard cancellation", async () => {
    const app = createShellDemo();
    const initial = requireSuccess(app.render({ columns: 80, rows: 24 }));
    requireSuccess(await app.dispatch("search", { kind: "keyboard", key: "/" }));
    assert.equal(app.snapshot().focusedNodeId, initial.targets.search);

    requireSuccess(await app.openModal());
    assert.equal(app.snapshot().focusedNodeId, initial.targets.dialog);
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Escape",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().dialogOpen, false);
    assert.equal(app.snapshot().focusedNodeId, initial.targets.search);
  });

  test("gives pointer users the same modal cancellation path", async () => {
    const app = createShellDemo();
    const initial = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const openNode = initial.scene.nodes.find((node) => node.semantics?.name === "open run");
    assert.ok(openNode);
    const openRegion = findExactHitRegion(initial, openNode.id);
    assert.ok(openRegion);
    for (const action of ["press", "release"]) {
      requireSuccess(
        await app.dispatchTerminal({
          type: "mouse",
          action,
          button: "primary",
          column: openRegion.rect.column,
          row: openRegion.rect.row,
          delta: 0,
          modifiers: [],
          routeGeneration: "0",
        }),
      );
    }
    assert.equal(app.snapshot().dialogOpen, true);
    const modal = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const dialogRegion = findExactHitRegion(modal, modal.targets.dialog);
    assert.ok(dialogRegion);
    for (const action of ["press", "release"]) {
      requireSuccess(
        await app.dispatchTerminal({
          type: "mouse",
          action,
          button: "primary",
          column: dialogRegion.rect.column,
          row: dialogRegion.rect.row,
          delta: 0,
          modifiers: [],
          routeGeneration: "0",
        }),
      );
    }
    assert.equal(app.snapshot().dialogOpen, false);
    assert.equal(app.snapshot().focusedNodeId, openNode.id);
  });

  test("edits focused text through key and bracketed-paste routes", async () => {
    const app = createShellDemo();
    requireSuccess(app.dispatchText("search", "abc"));
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Backspace",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().searchValue, "ab");
    requireSuccess(
      await app.dispatchTerminal({
        type: "paste",
        text: "[pasted]",
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().searchValue, "ab[pasted]");
    const receipt = requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Delete",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(receipt.event.type, "key");
    assert.equal(receipt.event.key, "delete");
    assert.equal(app.snapshot().searchValue, "ab[pasted]");
  });

  test("deletes one grapheme cluster per Backspace", async () => {
    const app = createShellDemo();
    requireSuccess(app.dispatchText("search", "👩‍💻"));
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Backspace",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().searchValue, "");
  });

  test("routes terminal keyboard, mouse, resize, and modal input", async () => {
    const app = createShellDemo();
    const tab = requireSuccess(
      await app.dispatchTerminal({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    );
    assert.equal(tab.route, "keyboard");
    assert.equal(app.snapshot().tabIndex, 1);

    const initial = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const sidebar = findHitRegion(initial, initial.targets.sidebar);
    assert.ok(sidebar);
    const mouse = requireSuccess(
      await app.dispatchTerminal({
        type: "mouse",
        action: "press",
        button: "primary",
        column: sidebar.rect.column,
        row: sidebar.rect.row,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(mouse.route, "pointer");
    requireSuccess(
      await app.dispatchTerminal({
        type: "resize",
        columns: 20,
        rows: 12,
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().viewport.columns, 20);
    requireSuccess(await app.openModal());
    requireSuccess(app.dispatchText("dialog", "n"));
    assert.equal(app.snapshot().modalValue, "n");
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Escape",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().dialogOpen, false);
  });

  test("keeps pointer release activation and modal focus inertness canonical", async () => {
    const app = createShellDemo();
    const initial = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const openNode = findOpenRunNode(initial);
    assert.ok(openNode);
    const nestedTextId = openNode.children[0];
    assert.ok(nestedTextId);
    const openRegion = findExactHitRegion(initial, nestedTextId);
    assert.ok(openRegion);
    assert.equal(openRegion.ownerId, BigInt(openNode.id));
    requireSuccess(
      await app.dispatchTerminal({
        type: "mouse",
        action: "press",
        button: "primary",
        column: openRegion.rect.column,
        row: openRegion.rect.row,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    const release = requireSuccess(
      await app.dispatchTerminal({
        type: "mouse",
        action: "release",
        button: "primary",
        column: openRegion.rect.column,
        row: openRegion.rect.row,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().dialogOpen, true);
    assert.equal(release.render.focusScopes.at(-1)?.id, "modal");
    assert.equal(app.snapshot().focusedNodeId, release.render.targets.dialog);

    const background = findHitRegion(
      requireSuccess(app.render({ columns: 80, rows: 24 })),
      initial.targets.search,
    );
    assert.ok(background);
    const blocked = await app.dispatchTerminal({
      type: "mouse",
      action: "press",
      button: "primary",
      column: background.rect.column,
      row: background.rect.row,
      delta: 0,
      modifiers: [],
      routeGeneration: "0",
    });
    assert.equal(blocked.ok, true);
    assert.equal(app.snapshot().focusedNodeId, initial.targets.dialog);
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Escape",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().dialogOpen, false);
    assert.equal(app.snapshot().focusedNodeId, openNode.id);
  });

  test("keeps input value and cursor state through the shared host", async () => {
    const app = createShellDemo();
    const initial = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const search = findHitRegion(initial, initial.targets.search);
    assert.ok(search);
    for (const action of ["press", "release"]) {
      requireSuccess(
        await app.dispatchTerminal({
          type: "mouse",
          action,
          button: "primary",
          column: search.rect.column,
          row: search.rect.row,
          delta: 0,
          modifiers: [],
          routeGeneration: "0",
        }),
      );
    }
    const typed = requireSuccess(
      await app.dispatchTerminal({ type: "text", text: "r", routeGeneration: "0" }),
    );
    assert.equal(app.snapshot().searchValue, "r");
    assert.equal(
      typed.render.scene.nodes.find((node) => node.id === typed.render.targets.search)?.props.value,
      "r",
    );
    assert.deepEqual(typed.render.frame.cursor, {
      column: search.rect.column + 1,
      row: search.rect.row,
      shape: "bar",
      visible: true,
    });
  });

  test("positions the input cursor by terminal cell width", () => {
    const narrow = createShellDemo();
    const narrowRender = requireSuccess(narrow.dispatchText("search", "r"));
    const narrowSearch = findExactHitRegion(
      narrowRender.render,
      narrowRender.render.targets.search,
    );
    assert.ok(narrowSearch);
    assertCursorInsertion(narrowRender.render, narrowSearch, 1, "head");

    const app = createShellDemo();
    const rendered = requireSuccess(app.dispatchText("search", "界"));
    const search = findExactHitRegion(rendered.render, rendered.render.targets.search);
    assert.ok(search);
    assertCursorInsertion(rendered.render, search, 2, "continuation");

    const combining = createShellDemo();
    const combiningRender = requireSuccess(combining.dispatchText("search", "e\u0301"));
    const combiningSearch = findExactHitRegion(
      combiningRender.render,
      combiningRender.render.targets.search,
    );
    assert.ok(combiningSearch);
    assertCursorInsertion(combiningRender.render, combiningSearch, 1, "head");

    const grapheme = createShellDemo();
    const graphemeRender = requireSuccess(grapheme.dispatchText("search", "👩‍💻"));
    const graphemeSearch = findExactHitRegion(
      graphemeRender.render,
      graphemeRender.render.targets.search,
    );
    assert.ok(graphemeSearch);
    assertCursorInsertion(graphemeRender.render, graphemeSearch, 2, "continuation");
  });

  test("windows long pasted input around its cell-aware caret across resizes", async () => {
    const app = createShellDemo();
    const longValue = `${"0123456789ABCDEFGHIJ".repeat(4)}界e\u0301👩‍💻tail`;
    requireSuccess(await app.dispatch("search", { kind: "keyboard", key: "/" }));
    requireSuccess(
      await app.dispatchTerminal({ type: "paste", text: longValue, routeGeneration: "0" }),
    );
    assert.equal(app.snapshot().searchValue, longValue);

    for (const [columns, rows] of [
      [20, 24],
      [40, 24],
    ]) {
      const resized = requireSuccess(
        await app.dispatchTerminal({
          type: "resize",
          columns,
          rows,
          routeGeneration: "0",
        }),
      );
      const rendered = resized.render;
      const placement = rendered.layout.placements.find(
        (candidate) => candidate.id === rendered.targets.search,
      );
      assert.ok(placement);
      assert.ok(placement.clippedRect);
      const spans = visibleInputSpans(rendered);
      const visibleText = spans.map((span) => span.text).join("");
      assert.match(visibleText, /tail$/u, `${columns}-column input keeps the pasted tail visible`);
      assert.equal(
        spans.at(-1)?.sourceEnd,
        longValue.length,
        `${columns}-column input keeps the caret at the full UTF-16 end offset`,
      );
      assert.deepEqual(rendered.frame.cursor, {
        column: placement.clippedRect.x + placement.clippedRect.width - 1,
        row: placement.rect.y,
        shape: "bar",
        visible: true,
      });
    }
  });

  test("rejects an invalid viewport instead of producing an empty frame", () => {
    const result = createShellDemo().render({ columns: 0, rows: 20 });

    assert.equal(result.ok, false);
    assert.equal(result.error?.operation, "schema.validate");
  });
});
