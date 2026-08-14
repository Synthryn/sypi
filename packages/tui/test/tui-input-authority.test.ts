import assert from "node:assert";
import { describe, it } from "node:test";
import { SelectList, type SelectListTheme } from "../src/components/select-list.ts";
import { SettingsList, type SettingsListTheme } from "../src/components/settings-list.ts";
import { Editor } from "../src/components/editor.ts";
import { adaptTuiEventAuthority } from "../src/event-authority-adapter.ts";
import type { PointerIntent, RenderContext } from "../src/pointer-regions.ts";
import {
  decodePointerInput,
  InputAuthority,
  type PointerPolicy,
  type TuiInputEvent,
  type TuiInputLayer,
} from "../src/input-authority.ts";
import { type Component, type Focusable, TUI } from "../src/tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";
import { defaultEditorTheme } from "./test-themes.ts";

const theme: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

const settingsTheme: SettingsListTheme = {
  label: (text) => text,
  value: (text) => text,
  description: (text) => text,
  cursor: "> ",
  hint: (text) => text,
};

class EventComponent implements Component, Focusable {
  focused = false;
  readonly events: TuiInputEvent[] = [];
  readonly inputLayer: TuiInputLayer;

  constructor(pointerPolicy: PointerPolicy, directPointer = true) {
    this.inputLayer = {
      pointerPolicy,
      directPointer,
      handleInput: (event) => this.events.push(event),
    };
  }

  render(): string[] {
    return [""];
  }

  invalidate(): void {}
}

class LegacyComponent implements Component {
  readonly inputs: string[] = [];

  handleInput(data: string): void {
    this.inputs.push(data);
  }

  render(): string[] {
    return [""];
  }

  invalidate(): void {}
}

class MutableLine implements Component {
  text = "collapsed";

  render(): string[] {
    return [this.text];
  }

  invalidate(): void {}
}

class SelectListAdapter implements Component, Focusable {
  focused = false;
  readonly inputLayer: TuiInputLayer;
  readonly selected: string[] = [];
  private readonly list: SelectList;

  constructor() {
    this.list = new SelectList(
      [
        { value: "first", label: "first" },
        { value: "second", label: "second" },
      ],
      2,
      theme,
    );
    this.list.onSelect = (item) => this.selected.push(item.value);
    this.inputLayer = {
      pointerPolicy: "full",
      directPointer: true,
      handleInput: (event) => this.handleEvent(event),
    };
  }

  render(width: number): string[] {
    return this.list.render(width);
  }

  invalidate(): void {
    this.list.invalidate();
  }

  private handleEvent(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.list.handleInput(event.data);
      return;
    }
    if (event.action !== "press" || event.button !== 0) return;
    this.list.setSelectedIndex(event.row);
    this.list.handleInput("\r");
  }
}

void describe("pointer decoding", () => {
  void it("decodes complete SGR reports to zero-based typed events", () => {
    assert.deepStrictEqual(decodePointerInput("\x1b[<0;4;7M"), {
      type: "pointer",
      action: "press",
      button: 0,
      column: 3,
      row: 6,
      rawButton: 0,
      data: "\x1b[<0;4;7M",
    });
    assert.deepStrictEqual(decodePointerInput("\x1b[<65;4;7M"), {
      type: "pointer",
      action: "wheel",
      delta: 1,
      column: 3,
      row: 6,
      rawButton: 65,
      data: "\x1b[<65;4;7M",
    });
  });

  void it("rejects malformed and non-positive coordinates", () => {
    for (const data of ["x", "\x1b[<0;1M", "\x1b[<0;0;1M", "\x1b[<0;1;0M", "\x1b[<x;1;1M"]) {
      assert.strictEqual(decodePointerInput(data), undefined);
    }
  });

  void it("does not turn horizontal trackpad gestures into vertical wheel input", () => {
    assert.strictEqual(decodePointerInput("\x1b[<66;4;7M"), undefined);
    assert.strictEqual(decodePointerInput("\x1b[<67;4;7M"), undefined);
  });

  void it("rejects extended button reports instead of aliasing them to primary buttons", () => {
    for (const suffix of ["M", "m"]) {
      for (const button of [128, 129, 130, 131]) {
        assert.strictEqual(decodePointerInput(`\x1b[<${button};4;7${suffix}`), undefined);
      }
    }
  });
});

void describe("InputAuthority", () => {
  void it("keeps one owner and delivers typed input exactly once", () => {
    const authority = new InputAuthority<EventComponent>();
    const first = new EventComponent("full");
    const second = new EventComponent("full");

    authority.setOwner(first);
    assert.strictEqual(authority.dispatch("a"), "delivered");
    authority.setOwner(second);
    assert.strictEqual(authority.dispatch("\x1b[<0;2;3M"), "delivered");

    assert.deepStrictEqual(first.events, [{ type: "key", data: "a" }]);
    assert.strictEqual(second.events.length, 1);
    assert.strictEqual(second.events[0]?.type, "pointer");
  });

  void it("enforces pointer policy before component delivery", () => {
    const authority = new InputAuthority<EventComponent>();
    const none = new EventComponent("none");
    const clickOnly = new EventComponent("click-only");
    const full = new EventComponent("full");

    authority.setOwner(none);
    assert.strictEqual(authority.dispatch("\x1b[<0;1;1M"), "filtered");
    authority.setOwner(clickOnly);
    assert.strictEqual(authority.dispatch("\x1b[<0;1;1M"), "delivered");
    assert.strictEqual(authority.dispatch("\x1b[<35;1;1M"), "filtered");
    // Wheel scrolls the focused viewport under click-only tracking; only
    // plain motion still needs a "full" lease.
    assert.strictEqual(authority.dispatch("\x1b[<64;1;1M"), "delivered");
    authority.setOwner(full);
    assert.strictEqual(authority.dispatch("\x1b[<35;1;1M"), "delivered");
    assert.strictEqual(authority.dispatch("\x1b[<64;1;1M"), "delivered");

    assert.strictEqual(none.events.length, 0);
    assert.strictEqual(clickOnly.events.length, 2);
    assert.strictEqual(full.events.length, 2);
  });

  void it("drops malformed pointer-like reports instead of dispatching them as keys", () => {
    const authority = new InputAuthority<LegacyComponent>();
    const legacy = new LegacyComponent();
    authority.setOwner(legacy);

    assert.strictEqual(authority.dispatch("text"), "delivered");
    assert.strictEqual(authority.dispatch("\x1b[<0;1;1M"), "filtered");
    assert.strictEqual(authority.dispatch("\x1b[<broken"), "filtered");
    assert.deepStrictEqual(legacy.inputs, ["text"]);
  });
});

void describe("TUI input authority", () => {
  void it("drops malformed pointer-like input before it reaches the focused host", () => {
    const terminal = new VirtualTerminal();
    const tui = new TUI(terminal);
    const legacy = new LegacyComponent();
    tui.addChild(legacy);
    tui.setFocus(legacy);
    tui.start();

    terminal.sendInput("\x1b[<broken");
    terminal.sendInput("x");

    assert.deepStrictEqual(legacy.inputs, ["x"]);
    tui.stop();
  });

  void it("routes keys and pointer reports only to top visible focus owner", () => {
    const terminal = new VirtualTerminal();
    const tui = new TUI(terminal);
    const editor = new EventComponent("full");
    const status = new EventComponent("full");
    const dialog = new EventComponent("full");
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();

    const statusHandle = tui.showOverlay(status, { nonCapturing: true });
    const dialogHandle = tui.showOverlay(dialog);
    terminal.sendInput("x");
    terminal.sendInput("\x1b[<0;1;1M");

    assert.strictEqual(dialog.focused, true);
    assert.strictEqual(dialog.events.length, 2);
    assert.strictEqual(editor.events.length, 0);
    assert.strictEqual(status.events.length, 0);

    dialogHandle.hide();
    terminal.sendInput("y");
    terminal.sendInput("\x1b[<0;1;1M");

    assert.strictEqual(editor.focused, true);
    assert.strictEqual(editor.events.length, 2);
    assert.strictEqual(status.events.length, 0);
    statusHandle.hide();
    tui.stop();
  });

  void it("keeps a declared overlay descendant's full pointer lease until the overlay closes", () => {
    const terminal = new VirtualTerminal();
    const tui = new TUI(terminal);
    const editor = new EventComponent("none");
    const delegate = new EventComponent("none", true);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();

    const handle = tui.showOverlay(new LegacyComponent(), {
      pointerPolicy: "full",
      focusDescendants: [delegate],
    });
    tui.setFocus(delegate);
    terminal.sendInput("x");
    terminal.sendInput("\x1b[<32;1;1M");
    terminal.sendInput("\x1b[<64;1;1M");

    assert.strictEqual(delegate.focused, true);
    assert.deepStrictEqual(delegate.events, [
      { type: "key", data: "x" },
      {
        type: "pointer",
        action: "move",
        button: 0,
        column: 0,
        row: 0,
        rawButton: 32,
        data: "\x1b[<32;1;1M",
      },
      {
        type: "pointer",
        action: "wheel",
        delta: -1,
        column: 0,
        row: 0,
        rawButton: 64,
        data: "\x1b[<64;1;1M",
      },
    ]);

    handle.hide();
    terminal.sendInput("\x1b[<32;1;1M");
    assert.strictEqual(editor.events.length, 0);
    tui.stop();
  });

  void it("adapts a built-in list to equivalent keyboard and pointer activation", () => {
    const terminal = new VirtualTerminal();
    const tui = new TUI(terminal);
    const list = new SelectListAdapter();
    tui.addChild(list);
    tui.setFocus(list);
    tui.start();

    terminal.sendInput("\x1b[B");
    terminal.sendInput("\r");
    terminal.sendInput("\x1b[<0;1;2M");

    assert.deepStrictEqual(list.selected, ["second", "second"]);
    tui.stop();
  });

  void it("adapts a list through the package event authority", () => {
    const terminal = new VirtualTerminal();
    const tui = new TUI(terminal);
    const list = new SelectListAdapter();
    const adapter = adaptTuiEventAuthority(list);
    tui.addChild(adapter);
    tui.setFocus(adapter);
    tui.start();

    terminal.sendInput("\x1b[B");
    terminal.sendInput("\r");

    assert.deepStrictEqual(list.selected, ["second"]);
    tui.stop();
  });

  void it("keeps Escape, text, pointer, and focus under one package authority", () => {
    const terminal = new VirtualTerminal();
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    const editorAdapter = adaptTuiEventAuthority(editor);
    const captured: TuiInputEvent[] = [];
    const passive: TuiInputEvent[] = [];
    const dialog = adaptTuiEventAuthority(new LegacyComponent(), {
      pointerPolicy: "full",
      directPointer: true,
      handleInput: (event) => captured.push(event),
    });
    const status = adaptTuiEventAuthority(new LegacyComponent(), {
      handleInput: (event) => passive.push(event),
    });
    tui.addChild(editorAdapter);
    tui.setFocus(editorAdapter);
    tui.setCancelKeyMatcher((data) => data === "\x1b");
    let escapes = 0;
    tui.registerCancelClaim({
      rung: "request",
      isActive: () => true,
      settle: () => {
        escapes += 1;
      },
    });
    tui.start();
    const statusHandle = tui.showOverlay(status, { nonCapturing: true });
    const dialogHandle = tui.showOverlay(dialog);

    terminal.sendInput("\x1b");
    terminal.sendInput("x");
    terminal.sendInput("\x1b[<0;1;1M");

    assert.strictEqual(escapes, 1);
    assert.deepStrictEqual(captured, [
      { type: "key", data: "x" },
      {
        type: "pointer",
        action: "press",
        button: 0,
        column: 0,
        row: 0,
        rawButton: 0,
        data: "\x1b[<0;1;1M",
      },
    ]);
    assert.deepStrictEqual(passive, []);

    dialogHandle.hide();
    terminal.sendInput("a");

    assert.strictEqual(editorAdapter.focused, true);
    assert.strictEqual(editor.focused, true);
    assert.strictEqual(editor.getText(), "a");
    statusHandle.hide();
    tui.stop();
  });

  void it("resolves a global cancel before extension listeners can consume it", () => {
    const terminal = new VirtualTerminal();
    const tui = new TUI(terminal);
    const editor = new EventComponent("none");
    let cancels = 0;
    let listenerCalls = 0;
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.setCancelKeyMatcher((data) => data === "\x1b");
    tui.registerCancelClaim({
      rung: "live-operation",
      isActive: () => true,
      settle: () => {
        cancels += 1;
      },
    });
    tui.addInputListener(() => {
      listenerCalls += 1;
      return { consume: true };
    });
    tui.start();

    terminal.sendInput("\x1b");

    assert.strictEqual(cancels, 1);
    assert.strictEqual(listenerCalls, 0);
    assert.deepStrictEqual(editor.events, []);
    tui.stop();
  });

  void it("delivers a focused overlay cancel before extension listeners", () => {
    const terminal = new VirtualTerminal();
    const tui = new TUI(terminal);
    const editor = new EventComponent("none");
    const dialog = new EventComponent("none");
    let listenerCalls = 0;
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.setCancelKeyMatcher((data) => data === "\x1b");
    tui.addInputListener(() => {
      listenerCalls += 1;
      return { consume: true };
    });
    tui.start();
    tui.showOverlay(dialog);

    terminal.sendInput("\x1b");

    assert.deepStrictEqual(dialog.events, [{ type: "key", data: "\x1b" }]);
    assert.strictEqual(listenerCalls, 0);
    tui.stop();
  });

  void it("renders state changed by a consumed global listener", async () => {
    const terminal = new VirtualTerminal(20, 4);
    const tui = new TUI(terminal);
    const output = new MutableLine();
    const editor = new EventComponent("none");
    tui.setApplicationViewport(true);
    tui.addChild(output);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.addInputListener((data) => {
      if (data !== "\x0f") return undefined;
      output.text = "expanded";
      return { consume: true };
    });
    tui.start();
    await terminal.waitForRender();

    terminal.sendInput("\x0f");
    await terminal.waitForRender();

    assert.ok(terminal.getViewport().includes("expanded"));
    assert.deepStrictEqual(editor.events, []);
    tui.stop();
  });
});

void describe("SettingsList pointer interaction", () => {
  void it("matches keyboard selection, activation, scrolling, and cancellation", () => {
    const changes: Array<{ id: string; value: string }> = [];
    let cancels = 0;
    const list = new SettingsList(
      [
        { id: "first", label: "First", currentValue: "off", values: ["off", "on"] },
        { id: "second", label: "Second", currentValue: "left", values: ["left", "right"] },
      ],
      2,
      settingsTheme,
      (id, value) => changes.push({ id, value }),
      () => {
        cancels += 1;
      },
    );
    const regions: Array<{ id: string; handlePointer: (intent: PointerIntent) => void }> = [];
    const context: RenderContext = {
      publish: (region) => {
        regions.push(region);
      },
      offset: () => context,
    };

    list.render(60, context);
    regions[1]?.handlePointer({ kind: "hover", column: 0, row: 0 });
    assert.match(list.render(60)[1] ?? "", /^> Second/);
    regions[1]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    assert.deepStrictEqual(changes, [{ id: "second", value: "right" }]);
    regions[1]?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    assert.match(list.render(60)[0] ?? "", /^> First/);
    regions[0]?.handlePointer({ kind: "dismiss", column: 0, row: 0 });
    assert.strictEqual(cancels, 1);
  });

  void it("routes rendered settings rows through TUI mouse input", async () => {
    const changes: Array<{ id: string; value: string }> = [];
    let cancels = 0;
    const terminal = new VirtualTerminal();
    const tui = new TUI(terminal);
    const list = new SettingsList(
      [
        { id: "first", label: "First", currentValue: "off", values: ["off", "on"] },
        { id: "second", label: "Second", currentValue: "left", values: ["left", "right"] },
      ],
      2,
      settingsTheme,
      (id, value) => changes.push({ id, value }),
      () => {
        cancels += 1;
      },
    );
    const surface = adaptTuiEventAuthority(list, { pointerPolicy: "full" });
    tui.addChild(surface);
    tui.setFocus(surface);
    tui.start();
    await terminal.waitForRender();

    terminal.sendInput("\x1b[<0;1;2M");
    terminal.sendInput("\x1b[<0;1;2m");
    terminal.sendInput("\x1b[<64;1;1M");
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<0;1;1m");
    terminal.sendInput("\x1b[<2;1;1M");

    assert.deepStrictEqual(changes, [
      { id: "second", value: "right" },
      { id: "first", value: "on" },
    ]);
    assert.strictEqual(cancels, 1);
    tui.stop();
  });
});
