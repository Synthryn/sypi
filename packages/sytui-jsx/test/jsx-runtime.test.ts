import { describe, expect, it } from "vitest";

import {
  CustomSurface,
  Input,
  Overlay,
  Portal,
  ScrollArea,
  Text,
  View,
  jsx,
  jsxDEV,
  jsxs,
  mount,
  type AppSource,
  type UIElement,
} from "../src/index.ts";

function sourceWithState(initial: Readonly<{ readonly value: string }>): {
  readonly source: AppSource<Readonly<{ readonly value: string }>>;
  readonly update: (value: Readonly<{ readonly value: string }>) => void;
} {
  let state = initial;
  let listener: (() => void) | null = null;
  const source: AppSource<Readonly<{ readonly value: string }>> = {
    getSnapshot: () => state,
    subscribe: (next) => {
      listener = next;
      return () => {
        if (listener === next) listener = null;
      };
    },
    render: (next) =>
      jsxs(View, {
        label: "shell",
        children: [
          jsx(Text, { text: next.value }, "value"),
          jsx(Input, { value: next.value }, "input"),
        ],
      }),
    dispose: () => undefined,
  };
  return {
    source,
    update: (next) => {
      state = next;
      listener?.();
    },
  };
}

function unsafeElement(): UIElement {
  return jsx("text", { value: () => "not serializable" });
}

describe("SyTUI native JSX runtime", () => {
  it("creates immutable keyed semantic elements for the reference shell", () => {
    const shell = jsxs(
      View,
      {
        label: "app shell",
        children: [
          jsx(Text, { text: "navbar" }, "navbar"),
          jsx(
            ScrollArea,
            { offsetRow: 2, children: jsx(Text, { text: "list" }, "list") },
            "list-area",
          ),
          jsx(
            Portal,
            { target: "modal-layer", children: jsx(Overlay, { layer: "modal" }) },
            "modal",
          ),
        ],
      },
      "shell",
    );
    const chart = jsx(CustomSurface, { protocol: "chart/0.1", alt: "chart summary" }, "chart");

    expect(shell).toMatchObject({ kind: "view", key: "shell", props: { label: "app shell" } });
    expect(shell.children.map((child) => child.key)).toEqual(["navbar", "list-area", "modal"]);
    expect(chart).toMatchObject({ kind: "custom-surface", props: { protocol: "chart/0.1" } });
    expect(Object.isFrozen(shell)).toBe(true);
    expect(Object.isFrozen(shell.children)).toBe(true);
    expect(jsxDEV(Text, { text: "dev" }, "dev", true).key).toBe("dev");
  });

  it("mounts complete revisions and keeps handles semantic and backend-free", () => {
    const state = sourceWithState({ value: "first" });
    const app = mount(state.source, { sessionGeneration: 7n });
    const handle = app.handle("input");

    expect(app.snapshot).toMatchObject({ sessionGeneration: 7n, revision: 1n, status: "active" });
    expect(handle.focus()).toEqual({ ok: true, value: null });
    expect(handle.scrollTo(2, 1)).toEqual({ ok: true, value: null });
    expect(handle.command("input.focus")).toEqual({ ok: true, value: null });
    expect(state.source.render(state.source.getSnapshot())).toMatchObject({ kind: "view" });
    state.update({ value: "second" });
    expect(app.snapshot).toMatchObject({ revision: 2n, state: { value: "second" } });
    expect(app.drainRequests().map((request) => request.kind)).toEqual([
      "focus",
      "scroll",
      "command",
    ]);
    expect(app.dispose()).toEqual({ ok: true, value: null });
    expect(handle.focus()).toMatchObject({ ok: false, error: { code: "mount-disposed" } });
  });

  it("rejects unsafe semantic props and supports keyed editor input", () => {
    expect(unsafeElement).toThrowError("props must contain bounded terminal-safe values");
    const editor = jsx(Input, { value: "draft", placeholder: "write", multiline: true }, "editor");
    expect(editor).toMatchObject({
      kind: "input",
      key: "editor",
      props: { value: "draft", placeholder: "write", multiline: true },
    });
  });
});
