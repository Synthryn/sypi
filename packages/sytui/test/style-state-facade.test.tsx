/** @jsxImportSource @sytui/jsx */

import { DEFAULT_THEME, type StyleTheme } from "@sytui/core";
import type { TerminalAppRenderContext } from "@sytui/host-node";
import { cx } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { createSytuiRenderRoot, type SytuiInteractionReceipt } from "../src/index.ts";

const theme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "public-style-state",
  recipes: {
    "focus-child": {
      base: { paint: { foreground: "white" } },
      variants: [
        { when: { state: { focus: true } }, style: { paint: { foreground: "red" } } },
        { when: { state: { active: true } }, style: { paint: { foreground: "yellow" } } },
      ],
    },
    "focus-parent": {
      base: { paint: { background: "black" } },
      variants: [
        { when: { state: { focusWithin: true } }, style: { paint: { background: "blue" } } },
      ],
    },
    stateful: {
      base: { paint: { foreground: "white", background: "black" } },
      variants: [
        { when: { state: { selected: true } }, style: { paint: { foreground: "green" } } },
        { when: { state: { active: true } }, style: { paint: { foreground: "yellow" } } },
        { when: { state: { disabled: true } }, style: { paint: { foreground: "magenta" } } },
      ],
    },
    "hover-child": {
      base: { paint: { foreground: "white" } },
      variants: [{ when: { state: { hover: true } }, style: { paint: { foreground: "red" } } }],
    },
  },
};

const baseContext: TerminalAppRenderContext = {
  events: [],
  interaction: {
    focusedNodeId: null,
    terminalFocused: true,
    viewport: { columns: 32, rows: 4 },
  },
  previousFrame: null,
  reason: "initial",
};

const element = (
  <view id={1n} style={{ recipe: "focus-parent" }}>
    <text
      id={2n}
      text="focused"
      semantics={{ role: "button" }}
      style={{ recipe: "focus-child", interaction: { focusable: true } }}
    />
    <text
      id={4n}
      text="selected"
      semantics={{ role: "button", state: { selected: true } }}
      style={{ recipe: "stateful" }}
    />
    <text id={3n} text="disabled" style={{ recipe: "stateful", interaction: { disabled: true } }} />
  </view>
);

const utilityElement = (
  <view
    id={10n}
    className={cx("bg-surface", "focus-within:bg-focus")}
    semantics={{ role: "region" }}
  >
    <text
      id={11n}
      text="focused"
      className={cx("fg-text", "focus:fg-danger")}
      style={{ interaction: { focusable: true } }}
    />
    <text
      id={12n}
      text="selected"
      className={cx("fg-text", "selected:fg-success", "active:fg-warning")}
      semantics={{ role: "button", state: { selected: true } }}
    />
    <text
      id={13n}
      text="disabled"
      className={cx("fg-text", "disabled:fg-muted")}
      semantics={{ role: "button", state: { disabled: true } }}
    />
  </view>
);

const utilityElementWithoutSelection = (
  <view
    id={10n}
    className={cx("bg-surface", "focus-within:bg-focus")}
    semantics={{ role: "region" }}
  >
    <text
      id={11n}
      text="focused"
      className={cx("fg-text", "focus:fg-danger")}
      style={{ interaction: { focusable: true } }}
    />
    <text
      id={12n}
      text="selected"
      className={cx("fg-text", "selected:fg-success", "active:fg-warning")}
      semantics={{ role: "button" }}
    />
    <text id={13n} text="disabled" className={cx("fg-text", "disabled:fg-muted")} />
  </view>
);

const hoverElement = (
  <text
    id={21n}
    text="hovered"
    semantics={{ role: "button" }}
    style={{ recipe: "hover-child", interaction: { focusable: true } }}
  />
);

const hoverUtilityElement = (
  <view id={30n} semantics={{ role: "region" }}>
    <text id={31n} text="first" className={cx("fg-text", "hover:fg-danger")} />
    <text id={32n} text="second" className={cx("fg-text", "hover:fg-success")} />
  </view>
);

function pointerMoveReceipt(ownerId: bigint | null, column: number): SytuiInteractionReceipt {
  return {
    command: null,
    event: {
      action: "move",
      button: "none",
      column,
      delta: 0,
      modifiers: [],
      row: 0,
      routeGeneration: "1",
      type: "mouse",
    },
    handled: true,
    keyboard: null,
    pointer: {
      activated: false,
      cancelled: false,
      captured: false,
      event: null,
      ownerId,
      targetId: ownerId,
    },
    route: "pointer",
    targetId: ownerId,
    terminalFocused: true,
    viewport: { columns: 32, rows: 4 },
  };
}

function focusLossReceipt(): SytuiInteractionReceipt {
  return {
    command: null,
    event: { focused: false, routeGeneration: "1", type: "focus" },
    handled: true,
    keyboard: null,
    pointer: null,
    route: "focus",
    targetId: null,
    terminalFocused: false,
    viewport: { columns: 32, rows: 4 },
  };
}

function resizeReceipt(): SytuiInteractionReceipt {
  return {
    command: null,
    event: { columns: 40, rows: 6, routeGeneration: "1", type: "resize" },
    handled: true,
    keyboard: null,
    pointer: null,
    route: "resize",
    targetId: null,
    terminalFocused: true,
    viewport: { columns: 40, rows: 6 },
  };
}

describe("public style-state projection", () => {
  it("projects utility state variants from the committed public interaction graph", () => {
    const renderRoot = createSytuiRenderRoot();
    const initial = renderRoot(utilityElement, baseContext);
    initial.onCommit?.();

    const focused = renderRoot(utilityElementWithoutSelection, {
      ...baseContext,
      interaction: { ...baseContext.interaction, focusedNodeId: 11n },
    });

    expect(focused.frame.styles).toContainEqual(expect.objectContaining({ foreground: "red" }));
    expect(focused.frame.styles).toContainEqual(expect.objectContaining({ foreground: "green" }));
    expect(focused.frame.styles).toContainEqual(expect.objectContaining({ background: "yellow" }));
    expect(focused.frame.styles).toContainEqual(expect.objectContaining({ foreground: "cyan" }));
  });

  it("projects active class variants from the current pointer receipt", () => {
    const renderRoot = createSytuiRenderRoot();
    const initial = renderRoot(utilityElement, baseContext);
    initial.onCommit?.();

    const active = renderRoot(utilityElementWithoutSelection, {
      ...baseContext,
      events: [
        {
          command: null,
          event: {
            action: "press",
            button: "primary",
            column: 1,
            delta: 0,
            modifiers: [],
            row: 0,
            routeGeneration: "1",
            type: "mouse",
          },
          handled: true,
          keyboard: null,
          pointer: null,
          route: "pointer",
          targetId: 12n,
          terminalFocused: true,
          viewport: { columns: 32, rows: 4 },
        },
      ],
    });

    expect(active.frame.styles).toContainEqual(expect.objectContaining({ foreground: "yellow" }));
  });

  it("retains state variants when no-color lowering is enabled", () => {
    const renderRoot = createSytuiRenderRoot({ styleEnvironment: { noColor: true } });
    const initial = renderRoot(utilityElement, baseContext);
    initial.onCommit?.();

    const rendered = renderRoot(utilityElementWithoutSelection, {
      ...baseContext,
      interaction: { ...baseContext.interaction, focusedNodeId: 11n },
    });

    expect(rendered.frame.styles).toContainEqual(
      expect.objectContaining({ background: "default", foreground: "default" }),
    );
    expect(rendered.frame.styles.every((style) => style.background === "default")).toBe(true);
    expect(rendered.frame.styles.every((style) => style.foreground === "default")).toBe(true);
  });

  it("applies focus, focus-within, selected, and disabled variants in one render", () => {
    const renderRoot = createSytuiRenderRoot({ theme });
    const rendered = renderRoot(element, {
      ...baseContext,
      interaction: { ...baseContext.interaction, focusedNodeId: 2n },
    });

    expect(rendered.frame.styles).toContainEqual(expect.objectContaining({ foreground: "red" }));
    expect(rendered.frame.styles).toContainEqual(expect.objectContaining({ background: "blue" }));
    expect(rendered.frame.styles).toContainEqual(expect.objectContaining({ foreground: "green" }));
    expect(rendered.frame.styles).toContainEqual(
      expect.objectContaining({ foreground: "magenta" }),
    );
  });

  it("only reuses style state after the matching frame commits", () => {
    const renderRoot = createSytuiRenderRoot({ theme });
    const focused = renderRoot(element, {
      ...baseContext,
      interaction: { ...baseContext.interaction, focusedNodeId: 2n },
    });
    const uncommitted = renderRoot(element, baseContext);

    expect(focused.frame.styles).toContainEqual(expect.objectContaining({ foreground: "red" }));
    expect(uncommitted.frame.styles).not.toContainEqual(
      expect.objectContaining({ foreground: "red" }),
    );

    focused.onCommit?.();
    const committed = renderRoot(element, baseContext);
    expect(committed.frame.styles).not.toContainEqual(
      expect.objectContaining({ foreground: "red" }),
    );
  });

  it("does not let an older commit replace newer interaction artifacts", () => {
    const renderRoot = createSytuiRenderRoot();
    const initial = renderRoot(utilityElement, baseContext);
    const replacement = renderRoot(utilityElementWithoutSelection, baseContext);

    replacement.onCommit?.();
    initial.onCommit?.();

    const committed = renderRoot(utilityElementWithoutSelection, baseContext);
    expect(committed.frame.styles).not.toContainEqual(
      expect.objectContaining({ foreground: "green" }),
    );
  });

  it("derives an active variant from a committed pointer press", () => {
    const renderRoot = createSytuiRenderRoot({ theme });
    const initial = renderRoot(element, baseContext);
    initial.onCommit?.();

    const active = renderRoot(element, {
      ...baseContext,
      events: [
        {
          command: null,
          event: {
            action: "press",
            button: "primary",
            column: 0,
            delta: 0,
            modifiers: [],
            row: 0,
            routeGeneration: "1",
            type: "mouse",
          },
          handled: true,
          keyboard: null,
          pointer: {
            activated: false,
            cancelled: false,
            captured: false,
            event: null,
            ownerId: 2n,
            targetId: 2n,
          },
          route: "pointer",
          targetId: 2n,
          terminalFocused: true,
          viewport: { columns: 32, rows: 4 },
        },
      ],
    });

    expect(active.frame.styles).toContainEqual(expect.objectContaining({ foreground: "yellow" }));
  });

  it("projects and retains the committed pointer hover owner", () => {
    const renderRoot = createSytuiRenderRoot({ theme });
    const initial = renderRoot(hoverElement, baseContext);
    initial.onCommit?.();

    const hover = renderRoot(hoverElement, {
      ...baseContext,
      events: [
        {
          command: null,
          event: {
            action: "move",
            button: "none",
            column: 0,
            delta: 0,
            modifiers: [],
            row: 0,
            routeGeneration: "1",
            type: "mouse",
          },
          handled: true,
          keyboard: null,
          pointer: {
            activated: false,
            cancelled: false,
            captured: false,
            event: null,
            ownerId: 21n,
            targetId: 21n,
          },
          route: "pointer",
          targetId: 21n,
          terminalFocused: true,
          viewport: { columns: 32, rows: 4 },
        },
      ],
    });

    expect(hover.frame.styles).toContainEqual(expect.objectContaining({ foreground: "red" }));
    hover.onCommit?.();

    const retained = renderRoot(hoverElement, baseContext);
    expect(retained.frame.styles).toContainEqual(expect.objectContaining({ foreground: "red" }));

    const reflow = renderRoot(hoverElement, { ...baseContext, reason: "refresh" });
    expect(reflow.frame.styles).not.toContainEqual(expect.objectContaining({ foreground: "red" }));

    const leave = renderRoot(hoverElement, {
      ...baseContext,
      events: [
        {
          command: null,
          event: {
            action: "move",
            button: "none",
            column: 20,
            delta: 0,
            modifiers: [],
            row: 0,
            routeGeneration: "1",
            type: "mouse",
          },
          handled: true,
          keyboard: null,
          pointer: {
            activated: false,
            cancelled: false,
            captured: false,
            event: null,
            ownerId: null,
            targetId: null,
          },
          route: "pointer",
          targetId: null,
          terminalFocused: true,
          viewport: { columns: 32, rows: 4 },
        },
      ],
    });
    expect(leave.frame.styles).not.toContainEqual(expect.objectContaining({ foreground: "red" }));
  });

  it("moves public utility hover between owners and clears it on leave, focus loss, and resize", () => {
    const renderRoot = createSytuiRenderRoot();
    const initial = renderRoot(hoverUtilityElement, baseContext);
    initial.onCommit?.();

    const entered = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(31n, 0)],
    });
    expect(entered.frame.styles).toContainEqual(expect.objectContaining({ foreground: "red" }));
    expect(entered.frame.styles).not.toContainEqual(
      expect.objectContaining({ foreground: "green" }),
    );
    entered.onCommit?.();

    const moved = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(32n, 1)],
    });
    expect(moved.frame.styles).toContainEqual(expect.objectContaining({ foreground: "green" }));
    expect(moved.frame.styles).not.toContainEqual(expect.objectContaining({ foreground: "red" }));
    moved.onCommit?.();

    const left = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(null, 20)],
    });
    expect(left.frame.styles).not.toContainEqual(expect.objectContaining({ foreground: "green" }));
    left.onCommit?.();

    const reentered = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(31n, 0)],
    });
    expect(reentered.frame.styles).toContainEqual(expect.objectContaining({ foreground: "red" }));
    reentered.onCommit?.();

    const unfocused = renderRoot(hoverUtilityElement, {
      ...baseContext,
      interaction: { ...baseContext.interaction, terminalFocused: false },
      events: [focusLossReceipt()],
    });
    expect(unfocused.frame.styles).not.toContainEqual(
      expect.objectContaining({ foreground: "red" }),
    );
    unfocused.onCommit?.();

    const focusedAgain = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(31n, 0)],
    });
    expect(focusedAgain.frame.styles).toContainEqual(
      expect.objectContaining({ foreground: "red" }),
    );
    focusedAgain.onCommit?.();

    const resized = renderRoot(hoverUtilityElement, {
      ...baseContext,
      interaction: {
        ...baseContext.interaction,
        viewport: { columns: 40, rows: 6 },
      },
      events: [resizeReceipt()],
    });
    expect(resized.frame.styles).not.toContainEqual(expect.objectContaining({ foreground: "red" }));
  });
});
