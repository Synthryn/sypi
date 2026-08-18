import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  mountSettingsSurface as mount,
  type SettingsSurfaceMountedSnapshot as MountedSnapshot,
  type SettingsSurfaceMountError as MountError,
  type SettingsSurfaceMountResult as MountResult,
  type SettingsSurfaceMountSource as AppSource,
} from "../src/settings-surface-mount.ts";
import { SettingsList, type SettingItem } from "../src/components/settings-list.ts";
import type { RenderContext } from "../src/pointer-regions.ts";
import {
  createSyPiSettingsSurface,
  KeybindingsManager,
  setKeybindings,
  SyTuiSettingsSurface,
  SyTuiSettingsSurfaceError,
  TUI,
  TUI_KEYBINDINGS,
  type Component,
  type SettingsListTheme,
  type SyTuiSettingsSurfaceActionOutcome,
  type SyTuiSettingsSurfaceItem,
  type SyTuiSettingsSurfaceMountedApp,
  type SyTuiSettingsSurfaceOptions,
} from "../src/index.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";
import { extractAnsiCode, visibleWidth } from "../src/utils.ts";

const theme: SettingsListTheme = {
  label: (text: string) => text,
  value: (text: string) => text,
  description: (text: string) => text,
  cursor: "→ ",
  hint: (text: string) => text,
  group: (text: string) => text,
};

function options(
  items: readonly SyTuiSettingsSurfaceItem[],
  overrides: Partial<SyTuiSettingsSurfaceOptions> = {},
): SyTuiSettingsSurfaceOptions {
  return {
    items,
    maxVisible: 5,
    theme,
    onChange: () => undefined,
    onCancel: () => undefined,
    reload: () => ({ items }),
    ...overrides,
  };
}

function legacyComponent(): Component {
  return { render: () => ["legacy path"], invalidate: () => undefined };
}

const mountFailure: MountError = {
  code: "mount-source-failed",
  operation: "test.mount",
  expected: ["a renderable source"],
  received: ["fault"],
  remedy: "repair the injected mount",
  redacted: true,
};

function failRefreshMount<State>(source: AppSource<State>): SyTuiSettingsSurfaceMountedApp<State> {
  const state = source.getSnapshot();
  const snapshot: MountedSnapshot<State> = {
    sessionGeneration: 1n,
    revision: 1n,
    state,
    rows: source.render(state),
    status: "active",
    error: null,
  };
  return {
    snapshot,
    refresh(): MountResult<MountedSnapshot<State>> {
      return { ok: false, error: mountFailure };
    },
    dispose(): MountResult<null> {
      source.dispose();
      return { ok: true, value: null };
    },
  };
}

function throwMount<State>(_source: AppSource<State>): SyTuiSettingsSurfaceMountedApp<State> {
  throw new Error("injected mount failure");
}

function throwingRefreshMount<State>(
  source: AppSource<State>,
): SyTuiSettingsSurfaceMountedApp<State> {
  const state = source.getSnapshot();
  return {
    snapshot: {
      sessionGeneration: 1n,
      revision: 1n,
      state,
      rows: source.render(state),
      status: "active",
      error: null,
    },
    refresh(): MountResult<MountedSnapshot<State>> {
      throw new Error("refresh api_key=do-not-leak");
    },
    dispose(): MountResult<null> {
      throw new Error("dispose api_key=do-not-leak");
    },
  };
}

function controlCodeMount<State>(source: AppSource<State>): SyTuiSettingsSurfaceMountedApp<State> {
  const state = source.getSnapshot();
  const snapshot: MountedSnapshot<State> = {
    sessionGeneration: 1n,
    revision: 1n,
    state,
    rows: ["\u001b[2Jsettings"],
    status: "active",
    error: null,
  };
  return {
    snapshot,
    refresh(): MountResult<MountedSnapshot<State>> {
      return { ok: true, value: snapshot };
    },
    dispose(): MountResult<null> {
      source.dispose();
      return { ok: true, value: null };
    },
  };
}

class ManualDeadline {
  #entries: { callback: () => void; active: boolean }[] = [];
  cancelled = 0;

  arm(callback: () => void): () => void {
    const entry = { callback, active: true };
    this.#entries.push(entry);
    return () => {
      if (!entry.active) return;
      entry.active = false;
      this.cancelled += 1;
    };
  }

  expire(): void {
    this.#entries.find((entry) => entry.active)?.callback();
  }
}

function assertNoTerminalControls(lines: readonly string[]): void {
  for (const line of lines) {
    for (const character of line) {
      const codePoint = character.codePointAt(0);
      assert.ok(codePoint !== undefined);
      assert.ok(
        !(
          codePoint < 0x20 ||
          (codePoint >= 0x7f && codePoint <= 0x9f) ||
          (codePoint >= 0xd800 && codePoint <= 0xdfff) ||
          codePoint === 0x61c ||
          codePoint === 0x200e ||
          codePoint === 0x200f ||
          (codePoint >= 0x202a && codePoint <= 0x202e) ||
          (codePoint >= 0x2066 && codePoint <= 0x2069)
        ),
      );
    }
  }
}

function semanticRows(lines: readonly string[]): string[] {
  return lines.map((line) => {
    let text = "";
    for (let index = 0; index < line.length;) {
      const ansi = extractAnsiCode(line, index);
      if (ansi !== null) {
        index += ansi.length;
        continue;
      }
      const character = line[index] ?? "";
      if (character >= " ") text += character;
      index += 1;
    }
    return text;
  });
}

void describe("SyTUI SyPi settings adapter", () => {
  void it("keeps the old component as the exact flag-off rollback path", () => {
    const legacy = legacyComponent();
    const selected = createSyPiSettingsSurface({
      useSyTui: false,
      legacy,
      settings: options([]),
    });

    assert.equal(selected, legacy);
    assert.deepEqual(selected.render(20), ["legacy path"]);
  });

  void it("matches SettingsList rows, row budgets, groups, descriptions, and narrow output", () => {
    const items: SettingItem[] = [
      {
        id: "theme",
        label: "Theme",
        currentValue: "dark",
        values: ["dark", "light"],
        group: "appearance",
        description: "choose the terminal color profile",
      },
      {
        id: "motion",
        label: "Motion",
        currentValue: "full",
        values: ["full", "reduced"],
        group: "appearance",
      },
      {
        id: "images",
        label: "Images",
        currentValue: "on",
        values: ["on", "off"],
        group: "media",
      },
    ];
    const display = { groupSpacing: 1, showDescription: true, showHint: true };
    const surface = new SyTuiSettingsSurface(options(items, { maxVisible: 2, display }));
    const legacy = new SettingsList(
      items.map((item) => ({ ...item })),
      2,
      theme,
      () => undefined,
      () => undefined,
      display,
    );

    for (const width of [20, 60]) {
      assert.deepEqual(surface.render(width), semanticRows(legacy.render(width)));
      assert.ok(surface.render(width).every((line) => visibleWidth(line) <= width));
    }
  });

  void it("pre-admits state, reloads uncertain command failures, and redacts error causes", () => {
    const calls: string[] = [];
    const surface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: (id, value) => {
          calls.push(`${id}:${value}`);
          throw new Error("\u001b[2Japi_key=super-secret\nbackend unavailable");
        },
      }),
    );

    surface.handleInput("\r");
    const lines = surface.render(60);
    assert.deepEqual(calls, ["theme:light"]);
    assert.ok(lines.some((line) => line.includes("command-failed")));
    assert.ok(lines.some((line) => line.includes("dark")));
    assert.ok(!lines.join("\n").includes("super-secret"));
    assertNoTerminalControls(lines);
    assert.equal(surface.lastError?.code, "command-failed");
    assert.equal(surface.lastError?.recovery, "reloaded");
  });

  void it("serializes async activation and restores state after promise rejection", async () => {
    const pending = Promise.withResolvers<void>();
    const calls: string[] = [];
    let cancels = 0;
    const surface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: (id, value) => {
          calls.push(`${id}:${value}`);
          return pending.promise;
        },
        onCancel: () => {
          cancels += 1;
        },
      }),
    );

    surface.handleInput("\r");
    surface.handleInput("\r");
    assert.deepEqual(calls, ["theme:light"]);
    assert.equal(cancels, 0);
    assert.ok(surface.render(60).some((line) => line.includes("light")));

    pending.reject(new Error("rejected update"));
    await pending.promise.catch(() => undefined);
    await Promise.resolve();

    const lines = surface.render(60);
    assert.equal(surface.lastError?.code, "command-failed");
    assert.ok(lines.some((line) => line.includes("dark")));
    assert.ok(lines.some((line) => line.includes("command-failed")));
    assert.deepEqual(calls, ["theme:light"]);
  });

  void it("requests VirtualTerminal repaints for async rejection, deadline, and authoritative completion", async () => {
    const rejected = Promise.withResolvers<void>();
    const rejectionTerminal = new VirtualTerminal(80, 12);
    const rejectionTui = new TUI(rejectionTerminal);
    const rejectionSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: () => rejected.promise,
        reload: () => ({
          items: [{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }],
        }),
      }),
      { requestRender: () => rejectionTui.requestRender() },
    );
    try {
      rejectionTui.addChild(rejectionSurface);
      rejectionTui.setFocus(rejectionSurface);
      rejectionTui.start();
      await rejectionTerminal.waitForRender();
      rejectionTerminal.sendInput("\r");
      await rejectionTerminal.waitForRender();

      rejected.reject(new Error("rejected"));
      await rejected.promise.catch(() => undefined);
      await rejectionTerminal.waitForRender();

      const viewport = rejectionTerminal.getViewport().join("\n");
      assert.match(viewport, /command-failed/);
      assert.match(viewport, /dark/);
    } finally {
      rejectionTui.stop();
    }

    const deadline = new ManualDeadline();
    const deadlinePending = Promise.withResolvers<void>();
    const deadlineTerminal = new VirtualTerminal(80, 12);
    const deadlineTui = new TUI(deadlineTerminal);
    const deadlineSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: () => deadlinePending.promise,
        reload: () => ({
          items: [
            {
              id: "theme",
              label: "Theme",
              currentValue: "system",
              values: ["dark", "light", "system"],
            },
          ],
        }),
      }),
      { deadline, requestRender: () => deadlineTui.requestRender() },
    );
    try {
      deadlineTui.addChild(deadlineSurface);
      deadlineTui.setFocus(deadlineSurface);
      deadlineTui.start();
      await deadlineTerminal.waitForRender();
      deadlineTerminal.sendInput("\r");
      await deadlineTerminal.waitForRender();

      deadline.expire();
      await deadlineTerminal.waitForRender();

      const viewport = deadlineTerminal.getViewport().join("\n");
      assert.match(viewport, /command-failed/);
      assert.match(viewport, /system/);
    } finally {
      deadlineTui.stop();
    }

    const completed = Promise.withResolvers<SyTuiSettingsSurfaceActionOutcome>();
    const completionTerminal = new VirtualTerminal(80, 12);
    const completionTui = new TUI(completionTerminal);
    const completionSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: () => completed.promise,
      }),
      { requestRender: () => completionTui.requestRender() },
    );
    try {
      completionTui.addChild(completionSurface);
      completionTui.setFocus(completionSurface);
      completionTui.start();
      await completionTerminal.waitForRender();
      completionTerminal.sendInput("\r");
      await completionTerminal.waitForRender();

      completed.resolve({
        kind: "authoritative",
        state: {
          items: [
            {
              id: "theme",
              label: "Theme",
              currentValue: "system",
              values: ["dark", "light", "system"],
            },
          ],
        },
      });
      await completed.promise;
      await completionTerminal.waitForRender();

      const viewport = completionTerminal.getViewport().join("\n");
      assert.match(viewport, /system/);
      assert.doesNotMatch(viewport, /command-failed/);
    } finally {
      completionTui.stop();
    }
  });

  void it("bounds nested activation and cancellation while a callback is running", () => {
    const calls: string[] = [];
    let cancels = 0;
    let surface: SyTuiSettingsSurface | undefined;
    surface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: (id, value) => {
          calls.push(`${id}:${value}`);
          surface?.handleInput("\r");
          surface?.handleInput("\u001b");
        },
        onCancel: () => {
          cancels += 1;
        },
      }),
    );

    surface.handleInput("\r");

    assert.deepEqual(calls, ["theme:light"]);
    assert.equal(cancels, 0);
    assert.ok(surface.render(60).some((line) => line.includes("light")));
  });

  void it("leases reentrant theme, render, and mount callbacks to one command and one snapshot", () => {
    let sourceState: unknown;
    let snapshotState: unknown;
    const reentrantMount = <State>(
      source: AppSource<State>,
    ): SyTuiSettingsSurfaceMountedApp<State> => {
      const mounted = mount(source);
      sourceState = source.getSnapshot();
      snapshotState = mounted.snapshot.state;
      return {
        get snapshot(): MountedSnapshot<State> {
          return mounted.snapshot;
        },
        refresh(): MountResult<MountedSnapshot<State>> {
          const refreshed = mounted.refresh();
          sourceState = source.getSnapshot();
          snapshotState = mounted.snapshot.state;
          return refreshed;
        },
        dispose(): MountResult<null> {
          return mounted.dispose();
        },
      };
    };
    let commands = 0;
    let surface: SyTuiSettingsSurface | undefined;
    const reentrantTheme: SettingsListTheme = {
      ...theme,
      label: (text) => {
        surface?.render(60);
        surface?.handleInput("\r");
        return text;
      },
    };
    surface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        theme: reentrantTheme,
        onChange: () => {
          commands += 1;
          surface?.render(60);
          surface?.handleInput("\r");
        },
      }),
      { mount: reentrantMount },
    );

    surface.handleInput("\r");

    assert.equal(commands, 1);
    assert.equal(sourceState, snapshotState);
    assert.equal(surface.lastError, null);
    assert.ok(surface.render(60).some((line) => line.includes("light")));
  });

  void it("reloads an authoritative state after mutation-before-throw without claiming preservation", () => {
    let reloads = 0;
    let applicationItems: SettingItem[] = [
      { id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light", "system"] },
    ];
    const surface = new SyTuiSettingsSurface(
      options(applicationItems, {
        onChange: () => {
          applicationItems = [
            {
              id: "theme",
              label: "Theme",
              currentValue: "system",
              values: ["dark", "light", "system"],
            },
          ];
          throw new Error("api_key=do-not-leak");
        },
        reload: () => {
          reloads += 1;
          return { items: applicationItems };
        },
      }),
    );

    surface.handleInput("\r");
    const lines = surface.render(60);

    assert.equal(reloads, 1);
    assert.equal(surface.lastError?.code, "command-failed");
    assert.equal(surface.lastError?.recovery, "reloaded");
    assert.ok(lines.some((line) => line.includes("system")));
    assert.ok(!lines.join("\n").includes("do-not-leak"));
  });

  void it("expires never-settling actions, aborts them, and quarantines late completion", async () => {
    const deadline = new ManualDeadline();
    const pending = Promise.withResolvers<void>();
    let aborted = false;
    let reloads = 0;
    const authoritative: SettingItem[] = [
      { id: "theme", label: "Theme", currentValue: "system", values: ["dark", "light", "system"] },
    ];
    const surface = new SyTuiSettingsSurface(
      options(
        [
          {
            id: "theme",
            label: "Theme",
            currentValue: "dark",
            values: ["dark", "light", "system"],
          },
        ],
        {
          onChange: (_id, _value, signal) => {
            signal.addEventListener("abort", () => {
              aborted = true;
            });
            return pending.promise;
          },
          reload: () => {
            reloads += 1;
            return { items: authoritative };
          },
        },
      ),
      { deadline },
    );

    surface.handleInput("\r");
    deadline.expire();
    const settled = surface.render(60);
    assert.equal(reloads, 1);
    assert.equal(aborted, true);
    assert.equal(surface.lastError?.code, "command-failed");
    assert.equal(surface.lastError?.recovery, "reloaded");
    assert.ok(settled.some((line) => line.includes("system")));

    pending.resolve();
    await pending.promise;
    await Promise.resolve();

    assert.equal(surface.lastError?.code, "command-failed");
    assert.equal(reloads, 1);
    assert.ok(surface.render(60).some((line) => line.includes("system")));
  });

  void it("settles an injected deadline that fires during action admission", () => {
    const pending = Promise.withResolvers<void>();
    const items = [
      { id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] },
    ];
    let reloads = 0;
    const surface = new SyTuiSettingsSurface(
      options(items, {
        onChange: () => pending.promise,
        reload: () => {
          reloads += 1;
          return { items };
        },
      }),
      {
        deadline: {
          arm(onDeadline): () => void {
            onDeadline();
            return () => undefined;
          },
        },
      },
    );

    surface.handleInput("\r");

    assert.equal(reloads, 1);
    assert.equal(surface.lastError?.recovery, "reloaded");
  });

  void it("allows resolved cancel to abort a pending action and reload safely", () => {
    const deadline = new ManualDeadline();
    const pending = Promise.withResolvers<void>();
    let aborted = false;
    let reloads = 0;
    const items = [
      { id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] },
    ];
    const surface = new SyTuiSettingsSurface(
      options(items, {
        onChange: (_id, _value, signal) => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
          return pending.promise;
        },
        reload: () => {
          reloads += 1;
          return { items };
        },
      }),
      { deadline },
    );

    surface.handleInput("\r");
    surface.handleInput("\u001b");

    assert.equal(aborted, true);
    assert.equal(reloads, 1);
    assert.equal(surface.lastError?.recovery, "reloaded");
    assert.equal(deadline.cancelled, 1);
  });

  void it("strips legacy theme controls before they can enter the JSX text tree", () => {
    const styledTheme: SettingsListTheme = {
      label: (text) => `\u001b[31m${text}\u001b[0m`,
      value: (text) => `\u001b]8;;https://example.test\u0007${text}\u001b]8;;\u0007`,
      description: (text) => `\u001b[2m${text}\u001b[0m`,
      cursor: "\u001b[7m→ \u001b[0m",
      hint: (text) => `\u001b[33m${text}\u001b[0m`,
      group: () => {
        throw new Error("theme callback failure");
      },
    };
    const surface = new SyTuiSettingsSurface(
      options(
        [
          {
            id: "theme",
            label: "Theme",
            currentValue: "dark",
            values: ["dark", "light"],
            group: "appearance",
          },
        ],
        { theme: styledTheme },
      ),
    );

    const lines = surface.render(60);
    assert.ok(lines.some((line) => line.includes("Theme")));
    assert.ok(lines.some((line) => line.includes("appearance")));
    assertNoTerminalControls(lines);
    assert.equal(surface.lastError?.code, "render-failed");
  });

  void it("uses a non-color focus marker and strips unpaired surrogates at text and theme boundaries", () => {
    const surface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        theme: {
          ...theme,
          cursor: "\u001b[7m\u001b[0m",
          label: (text) => `\ud800${text}\udfff`,
          value: (text) => `\ud800${text}`,
        },
      }),
    );

    const lines = surface.render(60);
    assert.ok(lines.some((line) => line.startsWith("> Theme")));
    assertNoTerminalControls(lines);

    for (const malformed of [
      { id: "bad\ud800", label: "Theme", currentValue: "dark" },
      { id: "theme", label: "Bad\udfff", currentValue: "dark" },
      { id: "theme", label: "Theme", currentValue: "bad\ud800" },
      { id: "theme", label: "Theme", currentValue: "dark", description: "bad\udfff" },
      { id: "theme", label: "Theme", currentValue: "dark", group: "bad\ud800" },
    ]) {
      assert.throws(
        () => new SyTuiSettingsSurface(options([malformed])),
        (error: unknown) =>
          error instanceof SyTuiSettingsSurfaceError && error.code === "invalid-options",
      );
    }
  });

  void it("bounds hostile theme output before it reaches semantic text", () => {
    const surface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        theme: {
          ...theme,
          label: () => "x".repeat(1025),
        },
      }),
    );

    const lines = surface.render(40);
    assert.ok(lines.some((line) => line.includes("Theme")));
    assert.ok(lines.every((line) => line.length <= 40));
  });

  void it("rejects unbounded or control-bearing public options with stable errors", () => {
    const sparseItems: SettingItem[] = [];
    sparseItems.length = 1;
    const sparseValues: string[] = ["off"];
    sparseValues.length = 2;
    const invalid = [
      options([], { maxVisible: 65 }),
      options([], { display: { groupSpacing: 5 } }),
      options(sparseItems),
      options([{ id: "bad\u001b[2J", label: "Bad", currentValue: "on" }]),
      options([
        {
          id: "sparse-values",
          label: "Sparse values",
          currentValue: "off",
          values: sparseValues,
        },
      ]),
      options([
        { id: "duplicate", label: "First", currentValue: "off" },
        { id: "duplicate", label: "Second", currentValue: "on" },
      ]),
      options([
        {
          id: "many-values",
          label: "Many values",
          currentValue: "0",
          values: Array.from({ length: 33 }, (_, index) => String(index)),
        },
      ]),
      options([{ id: "bad-surrogate", label: "Bad\ud800", currentValue: "on" }]),
    ];

    for (const value of invalid) {
      assert.throws(
        () => new SyTuiSettingsSurface(value),
        (error: unknown) =>
          error instanceof SyTuiSettingsSurfaceError &&
          error.code === "invalid-options" &&
          !error.retryable &&
          error.recovery === "preserved",
      );
    }
  });

  void it("retries failed cancellation only through its resolved cancel binding", () => {
    const changes: string[] = [];
    let cancellations = 0;
    setKeybindings(
      new KeybindingsManager(TUI_KEYBINDINGS, {
        "tui.select.up": "k",
        "tui.select.down": "j",
        "tui.select.confirm": "x",
        "tui.select.cancel": "q",
      }),
    );
    try {
      const surface = new SyTuiSettingsSurface(
        options(
          [{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }],
          {
            onChange: (id, value) => {
              changes.push(`${id}:${value}`);
            },
            onCancel: () => {
              cancellations += 1;
              if (cancellations === 1) throw new Error("\u001b]2;secret title\u0007");
            },
          },
        ),
      );

      const initial = surface.render(20);
      const initialLegend = initial.join("\n");
      assert.doesNotMatch(initialLegend, /move|page/);
      assert.match(initialLegend, /x/);
      assert.match(initialLegend, /space/);
      assert.match(initialLegend, /click/);
      assert.ok(initial.some((line) => line.includes("q/right-click")));
      assert.ok(initial.some((line) => line.includes("cancel")));

      surface.handleInput("q");
      const failed = surface.render(20);
      assert.equal(surface.lastError?.code, "cancel-failed");
      assert.ok(failed.some((line) => line.includes("q/right-click")));
      assert.ok(failed.some((line) => line.includes("retry cancel")));
      assert.ok(!failed.join("\n").includes("enter to retry"));
      assertNoTerminalControls(failed);

      surface.handleInput("x");
      assert.deepEqual(changes, []);
      assert.equal(surface.lastError?.code, "cancel-failed");
      assert.ok(surface.render(20).some((line) => line.includes("dark")));

      surface.handleInput("q");
      assert.equal(cancellations, 2);
      assert.equal(surface.lastError, null);
    } finally {
      setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS));
    }
  });

  void it("derives empty and retry legends from the same remapped keyboard and pointer routes", () => {
    setKeybindings(
      new KeybindingsManager(TUI_KEYBINDINGS, {
        "tui.select.confirm": "x",
        "tui.select.cancel": "q",
      }),
    );
    try {
      const empty = new SyTuiSettingsSurface(options([]));
      const emptyLegend = empty.render(80).join("\n");
      assert.match(emptyLegend, /q\/right-click cancel/);
      assert.doesNotMatch(emptyLegend, /change|move|page/);

      let attempts = 0;
      const surface = new SyTuiSettingsSurface(
        options(
          [{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }],
          {
            onChange: () => {
              attempts += 1;
              throw new Error("reject");
            },
          },
        ),
      );
      surface.handleInput("x");
      const retryLegend = surface.render(80).join("\n");
      assert.match(retryLegend, /x\/space\/click retry change/);
      assert.match(retryLegend, /q\/right-click cancel/);
      assert.doesNotMatch(retryLegend, /move|page/);

      surface.handleInput("q");
      assert.equal(attempts, 1);
      surface.handleInput("x");
      assert.equal(attempts, 2);
    } finally {
      setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS));
    }
  });

  void it("classifies injected mount and restore faults without running commands", () => {
    assert.throws(
      () => new SyTuiSettingsSurface(options([]), { mount: throwMount }),
      (error: unknown) =>
        error instanceof SyTuiSettingsSurfaceError &&
        error.code === "mount-failed" &&
        error.recovery === "disabled",
    );

    let commands = 0;
    const surface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: () => {
          commands += 1;
        },
      }),
      { mount: failRefreshMount },
    );

    surface.handleInput("\r");

    assert.equal(commands, 0);
    assert.equal(surface.lastError?.code, "restore-failed");
    assert.equal(surface.lastError?.recovery, "disabled");
    assert.deepEqual(surface.render(60), [
      "  settings restore failed",
      "  restore-failed",
      "  create a new settings surface",
    ]);
    surface.handleInput("\r");
    surface.handleInput("\u001b");
    assert.equal(commands, 0);
  });

  void it("sanitizes injected mount rows before they reach the terminal", () => {
    const surface = new SyTuiSettingsSurface(options([]), { mount: controlCodeMount });

    const rows = surface.render(80);

    assert.deepEqual(rows, ["settings"]);
    assertNoTerminalControls(rows);
  });

  void it("redacts thrown refresh and dispose faults through canonical outcomes", () => {
    const items = [
      { id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] },
    ];
    const refreshSurface = new SyTuiSettingsSurface(options(items), {
      mount: throwingRefreshMount,
    });

    assert.doesNotThrow(() => refreshSurface.handleInput("\r"));
    assert.equal(refreshSurface.lastError?.code, "restore-failed");
    assert.ok(!refreshSurface.render(60).join("\n").includes("do-not-leak"));

    const disposeSurface = new SyTuiSettingsSurface(options(items), {
      mount: throwingRefreshMount,
    });
    assert.doesNotThrow(() => disposeSurface.dispose());
    assert.equal(disposeSurface.lastError?.code, "dispose-failed");
    assert.ok(!String(disposeSurface.lastError).includes("do-not-leak"));
  });

  void it("bounds reloads, aborts them during disposal, and quarantines late settlement", async () => {
    const reloadDeadline = new ManualDeadline();
    const timedOutReload = Promise.withResolvers<{ items: readonly SettingItem[] }>();
    const deadlineReasons: unknown[] = [];
    const timeoutSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: () => {
          throw new Error("uncertain");
        },
        reload: (signal) => {
          signal.addEventListener("abort", () => deadlineReasons.push(signal.reason));
          return timedOutReload.promise;
        },
      }),
      { deadline: reloadDeadline },
    );

    timeoutSurface.handleInput("\r");
    assert.ok(timeoutSurface.render(60).some((line) => line.includes("reloading settings")));
    reloadDeadline.expire();

    assert.deepEqual(deadlineReasons, ["deadline"]);
    assert.equal(timeoutSurface.lastError?.code, "restore-failed");
    assert.ok(timeoutSurface.render(60).some((line) => line.includes("settings restore failed")));

    timedOutReload.resolve({
      items: [
        {
          id: "theme",
          label: "Theme",
          currentValue: "system",
          values: ["dark", "light", "system"],
        },
      ],
    });
    await timedOutReload.promise;
    await Promise.resolve();
    assert.equal(timeoutSurface.lastError?.code, "restore-failed");
    assert.ok(!timeoutSurface.render(60).some((line) => line.includes("system")));

    const disposedReload = Promise.withResolvers<{ items: readonly SettingItem[] }>();
    const disposalReasons: unknown[] = [];
    const disposalSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: () => {
          throw new Error("uncertain");
        },
        reload: (signal) => {
          signal.addEventListener("abort", () => disposalReasons.push(signal.reason));
          return disposedReload.promise;
        },
      }),
    );

    disposalSurface.handleInput("\r");
    disposalSurface.dispose();
    assert.deepEqual(disposalReasons, ["dispose"]);
    disposedReload.resolve({
      items: [
        {
          id: "theme",
          label: "Theme",
          currentValue: "system",
          values: ["dark", "light", "system"],
        },
      ],
    });
    await disposedReload.promise;
    await Promise.resolve();
    assert.deepEqual(disposalSurface.render(60), []);

    const synchronousReload = Promise.withResolvers<{ items: readonly SettingItem[] }>();
    const synchronousReasons: unknown[] = [];
    const synchronousDeadlineSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: () => {
          throw new Error("uncertain");
        },
        reload: (signal) => {
          signal.addEventListener("abort", () => synchronousReasons.push(signal.reason));
          return synchronousReload.promise;
        },
      }),
      {
        deadline: {
          arm(onDeadline): () => void {
            onDeadline();
            return () => undefined;
          },
        },
      },
    );

    synchronousDeadlineSurface.handleInput("\r");
    assert.deepEqual(synchronousReasons, ["deadline"]);
    assert.equal(synchronousDeadlineSurface.lastError?.code, "restore-failed");
    synchronousReload.resolve({
      items: [{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }],
    });
    await synchronousReload.promise;
  });

  void it("keeps successful signals live and aborts action and row callbacks once per cancellation reason", () => {
    let successfulSignal: AbortSignal | undefined;
    const successSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: (_id, _value, signal) => {
          successfulSignal = signal;
        },
      }),
    );
    successSurface.handleInput("\r");
    assert.equal(successfulSignal?.aborted, false);

    const cancelled = Promise.withResolvers<void>();
    const cancelReasons: unknown[] = [];
    const cancelSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: (_id, _value, signal) => {
          signal.addEventListener("abort", () => cancelReasons.push(signal.reason));
          return cancelled.promise;
        },
        reload: () => ({
          items: [{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }],
        }),
      }),
    );
    cancelSurface.handleInput("\r");
    cancelSurface.handleInput("\u001b");
    cancelSurface.dispose();
    assert.deepEqual(cancelReasons, ["cancel"]);

    const deadline = new ManualDeadline();
    const deadlinePending = Promise.withResolvers<void>();
    const deadlineReasons: unknown[] = [];
    const deadlineSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: (_id, _value, signal) => {
          signal.addEventListener("abort", () => deadlineReasons.push(signal.reason));
          return deadlinePending.promise;
        },
        reload: () => ({
          items: [{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }],
        }),
      }),
      { deadline },
    );
    deadlineSurface.handleInput("\r");
    deadline.expire();
    assert.deepEqual(deadlineReasons, ["deadline"]);

    const rowPending = Promise.withResolvers<void>();
    const rowReasons: unknown[] = [];
    const rowSurface = new SyTuiSettingsSurface(
      options([
        {
          id: "theme",
          label: "Theme",
          currentValue: "dark",
          values: ["dark", "light"],
          onChange: (_value, signal) => {
            signal?.addEventListener("abort", () => rowReasons.push(signal.reason));
            return rowPending.promise;
          },
        },
      ]),
    );
    rowSurface.handleInput("\r");
    rowSurface.dispose();
    assert.deepEqual(rowReasons, ["dispose"]);
  });

  void it("queues reentrant disposal behind the transition lease and disposes each mount once", () => {
    for (const trigger of ["theme", "refresh", "publish", "action"] as const) {
      let disposeCalls = 0;
      let surface: SyTuiSettingsSurface | undefined;
      const countingMount = <State>(
        source: AppSource<State>,
      ): SyTuiSettingsSurfaceMountedApp<State> => {
        const mounted = mount(source);
        return {
          get snapshot(): MountedSnapshot<State> {
            return mounted.snapshot;
          },
          refresh(): MountResult<MountedSnapshot<State>> {
            const refreshed = mounted.refresh();
            if (trigger === "refresh") surface?.dispose();
            return refreshed;
          },
          dispose(): MountResult<null> {
            disposeCalls += 1;
            return mounted.dispose();
          },
        };
      };
      const triggerTheme: SettingsListTheme =
        trigger === "theme"
          ? {
              ...theme,
              label: (text) => {
                surface?.dispose();
                return text;
              },
            }
          : theme;
      surface = new SyTuiSettingsSurface(
        options(
          [{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }],
          {
            theme: triggerTheme,
            onChange: () => {
              if (trigger === "action") surface?.dispose();
            },
          },
        ),
        { mount: countingMount },
      );

      if (trigger === "publish") {
        const context: RenderContext = {
          publish: () => surface?.dispose(),
          offset: () => context,
        };
        surface.render(80, context);
      } else if (trigger === "action") {
        surface.handleInput("\r");
      } else {
        surface.render(20);
      }
      surface.dispose();
      surface.dispose();
      assert.equal(disposeCalls, 1, trigger);
    }

    let emergencyDisposeCalls = 0;
    const emergencyMount = <State>(
      source: AppSource<State>,
    ): SyTuiSettingsSurfaceMountedApp<State> => {
      const mounted = mount(source);
      return {
        get snapshot(): MountedSnapshot<State> {
          return mounted.snapshot;
        },
        refresh(): MountResult<MountedSnapshot<State>> {
          return { ok: false, error: mountFailure };
        },
        dispose(): MountResult<null> {
          emergencyDisposeCalls += 1;
          return mounted.dispose();
        },
      };
    };
    const emergencySurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }]),
      { mount: emergencyMount },
    );
    emergencySurface.handleInput("\r");
    emergencySurface.dispose();
    emergencySurface.dispose();
    assert.equal(emergencySurface.lastError?.code, "restore-failed");
    assert.equal(emergencyDisposeCalls, 1);
  });

  void it("derives narrow and wide legends from live routes and publishes non-item cancel regions", async () => {
    const readOnly = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: [] }]),
    );
    for (const width of [20, 80]) {
      const legend = readOnly.render(width).join("\n");
      assert.match(legend, /cancel/);
      assert.doesNotMatch(legend, /move|page|change/);
      assert.ok(readOnly.render(width).every((line) => visibleWidth(line) <= width));
    }

    const pending = Promise.withResolvers<void>();
    const pendingSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: () => pending.promise,
      }),
    );
    pendingSurface.handleInput("\r");
    for (const width of [20, 80]) {
      const legend = pendingSurface.render(width).join("\n");
      assert.match(legend, /cancel/);
      assert.doesNotMatch(legend, /move|page|change/);
    }
    pendingSurface.dispose();

    const reloading = Promise.withResolvers<{ items: readonly SettingItem[] }>();
    const reloadingSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: () => {
          throw new Error("uncertain");
        },
        reload: () => reloading.promise,
      }),
    );
    reloadingSurface.handleInput("\r");
    for (const width of [20, 80]) {
      const legend = reloadingSurface.render(width).join("\n");
      assert.match(legend, /reloading settings/);
      assert.doesNotMatch(legend, /move|page|change|cancel/);
    }
    reloadingSurface.dispose();

    const allBindings = new SyTuiSettingsSurface(
      options(
        [
          { id: "first", label: "First", currentValue: "off", values: ["off", "on"] },
          { id: "second", label: "Second", currentValue: "left", values: ["left", "right"] },
        ],
        { maxVisible: 1 },
      ),
    );
    const narrowLegend = allBindings.render(20).join("\n");
    for (const binding of [
      "up",
      "down",
      "wheel",
      "pgup",
      "pgdn",
      "enter",
      "space",
      "click",
      "esc",
      "right-click",
    ]) {
      assert.match(narrowLegend, new RegExp(binding));
    }

    let emptyCancels = 0;
    const emptyTerminal = new VirtualTerminal(20, 12);
    const emptyTui = new TUI(emptyTerminal);
    const emptySurface = new SyTuiSettingsSurface(
      options([], {
        onCancel: () => {
          emptyCancels += 1;
        },
      }),
      { requestRender: () => emptyTui.requestRender() },
    );
    try {
      emptyTui.addChild(emptySurface);
      emptyTui.setFocus(emptySurface);
      emptyTui.start();
      await emptyTerminal.waitForRender();
      emptyTerminal.sendInput("\u001b[<2;1;2M");
      await emptyTerminal.waitForRender();
      assert.equal(emptyCancels, 1);
    } finally {
      emptyTui.stop();
    }

    let errorCancels = 0;
    const errorTerminal = new VirtualTerminal(20, 12);
    const errorTui = new TUI(errorTerminal);
    const errorItems = [
      { id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] },
    ];
    const errorSurface = new SyTuiSettingsSurface(
      options(errorItems, {
        onChange: () => {
          throw new Error("uncertain");
        },
        onCancel: () => {
          errorCancels += 1;
        },
        reload: () => ({ items: errorItems }),
      }),
      { requestRender: () => errorTui.requestRender() },
    );
    try {
      errorTui.addChild(errorSurface);
      errorTui.setFocus(errorSurface);
      errorTui.start();
      await errorTerminal.waitForRender();
      errorTerminal.sendInput("\r");
      await errorTerminal.waitForRender();
      assert.match(errorTerminal.getViewport().join("\n"), /command-failed/);
      errorTerminal.sendInput("\u001b[<2;1;1M");
      await errorTerminal.waitForRender();
      assert.equal(errorCancels, 1);
    } finally {
      errorTui.stop();
    }
  });

  void it("retries only the exact authoritative activation target", () => {
    const removedCalls: string[] = [];
    const removedSurface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: (id, value) => {
          removedCalls.push(`${id}:${value}`);
          throw new Error("uncertain");
        },
        reload: () => ({
          items: [{ id: "other", label: "Other", currentValue: "on", values: ["on", "off"] }],
        }),
      }),
    );
    removedSurface.handleInput("\r");
    assert.doesNotMatch(removedSurface.render(80).join("\n"), /retry change/);
    removedSurface.handleInput("\r");
    assert.deepEqual(removedCalls, ["theme:light"]);

    const changedCalls: string[] = [];
    const changedSurface = new SyTuiSettingsSurface(
      options(
        [
          {
            id: "theme",
            label: "Theme",
            currentValue: "dark",
            values: ["dark", "light", "system"],
          },
        ],
        {
          onChange: (id, value) => {
            changedCalls.push(`${id}:${value}`);
            throw new Error("uncertain");
          },
          reload: () => ({
            items: [
              {
                id: "theme",
                label: "Theme",
                currentValue: "system",
                values: ["dark", "light", "system"],
              },
            ],
          }),
        },
      ),
    );
    changedSurface.handleInput("\r");
    assert.doesNotMatch(changedSurface.render(80).join("\n"), /retry change/);
    changedSurface.handleInput("\r");
    assert.deepEqual(changedCalls, ["theme:light"]);

    const reorderedCalls: string[] = [];
    const reorderedSurface = new SyTuiSettingsSurface(
      options(
        [
          {
            id: "theme",
            label: "Theme",
            currentValue: "dark",
            values: ["dark", "light", "system"],
          },
          { id: "other", label: "Other", currentValue: "on", values: ["on", "off"] },
        ],
        {
          onChange: (id, value) => {
            reorderedCalls.push(`${id}:${value}`);
            throw new Error("uncertain");
          },
          reload: () => ({
            items: [
              { id: "other", label: "Other", currentValue: "on", values: ["on", "off"] },
              {
                id: "theme",
                label: "Theme",
                currentValue: "dark",
                values: ["dark", "system", "light"],
              },
            ],
          }),
        },
      ),
    );
    reorderedSurface.handleInput("\r");
    assert.match(reorderedSurface.render(80).join("\n"), /retry change/);
    reorderedSurface.handleInput("\r");
    assert.deepEqual(reorderedCalls, ["theme:light", "theme:light"]);
  });

  void it("reloads malformed claimed authoritative outcomes instead of treating them as void success", async () => {
    let synchronousReloads = 0;
    const initialItems = [
      { id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] },
    ];
    const synchronousSurface = new SyTuiSettingsSurface(
      options(initialItems, {
        onChange: () =>
          ({
            kind: "authoritative",
            state: { items: "malformed" },
          }) as unknown as SyTuiSettingsSurfaceActionOutcome,
        reload: () => {
          synchronousReloads += 1;
          return { items: initialItems };
        },
      }),
    );
    synchronousSurface.handleInput("\r");
    assert.equal(synchronousReloads, 1);
    assert.equal(synchronousSurface.lastError?.code, "command-failed");
    assert.ok(synchronousSurface.render(60).some((line) => line.includes("dark")));

    const malformedAsync = Promise.withResolvers<unknown>();
    let asynchronousReloads = 0;
    const asynchronousSurface = new SyTuiSettingsSurface(
      options(initialItems, {
        onChange: () => malformedAsync.promise as Promise<SyTuiSettingsSurfaceActionOutcome>,
        reload: () => {
          asynchronousReloads += 1;
          return { items: initialItems };
        },
      }),
    );
    asynchronousSurface.handleInput("\r");
    malformedAsync.resolve({
      kind: "authoritative",
      state: { initialItemId: "theme", items: null },
    });
    await malformedAsync.promise;
    await Promise.resolve();
    assert.equal(asynchronousReloads, 1);
    assert.equal(asynchronousSurface.lastError?.code, "command-failed");
  });

  void it("truncates a restored snapshot to the active viewport width", () => {
    const rollbackMount = <State>(
      source: AppSource<State>,
    ): SyTuiSettingsSurfaceMountedApp<State> => {
      const mounted = mount(source);
      return {
        get snapshot(): MountedSnapshot<State> {
          return mounted.snapshot;
        },
        refresh(): MountResult<MountedSnapshot<State>> {
          const state = source.getSnapshot();
          if (
            state !== null &&
            typeof state === "object" &&
            "width" in state &&
            state.width === 20
          ) {
            return { ok: false, error: mountFailure };
          }
          return mounted.refresh();
        },
        dispose(): MountResult<null> {
          return mounted.dispose();
        },
      };
    };
    const surface = new SyTuiSettingsSurface(
      options(
        [
          {
            id: "theme",
            label: "Theme",
            currentValue: "dark",
            values: ["dark", "light"],
            group: "appearance",
            description: "description remains bounded after a failed narrow refresh",
          },
        ],
        { display: { showDescription: true, showHint: true } },
      ),
      { mount: rollbackMount },
    );

    const wide = surface.render(80);
    const rollback = surface.render(20);
    assert.ok(wide.some((line) => line.includes("appearance")));
    assert.ok(wide.some((line) => line.includes("description")));
    assert.ok(rollback.some((line) => line.includes("appearance")));
    assert.ok(rollback.some((line) => line.includes("description")));
    assert.ok(rollback.every((line) => visibleWidth(line) <= 20));
  });

  void it("observes malformed and asynchronous mount disposal outcomes without unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const cases: Array<() => unknown> = [
        () => {
          throw new Error("dispose failure");
        },
        () => ({ ok: false, error: mountFailure }),
        () => ({ ok: true, value: "malformed" }),
      ];
      for (const disposeResult of cases) {
        const injectedMount = <State>(
          source: AppSource<State>,
        ): SyTuiSettingsSurfaceMountedApp<State> => {
          const mounted = mount(source);
          return {
            get snapshot(): MountedSnapshot<State> {
              return mounted.snapshot;
            },
            refresh(): MountResult<MountedSnapshot<State>> {
              return mounted.refresh();
            },
            dispose: () => disposeResult() as MountResult<null>,
          };
        };
        const surface = new SyTuiSettingsSurface(options([]), { mount: injectedMount });
        surface.dispose();
        assert.equal(surface.lastError?.code, "dispose-failed");
      }

      const asyncDispose = Promise.withResolvers<null>();
      const asyncMount = <State>(
        source: AppSource<State>,
      ): SyTuiSettingsSurfaceMountedApp<State> => {
        const mounted = mount(source);
        return {
          get snapshot(): MountedSnapshot<State> {
            return mounted.snapshot;
          },
          refresh(): MountResult<MountedSnapshot<State>> {
            return mounted.refresh();
          },
          dispose: () => asyncDispose.promise as unknown as MountResult<null>,
        };
      };
      const asyncSurface = new SyTuiSettingsSurface(options([]), { mount: asyncMount });
      asyncSurface.dispose();
      asyncDispose.reject(new Error("late dispose rejection"));
      await asyncDispose.promise.catch(() => undefined);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(asyncSurface.lastError?.code, "dispose-failed");
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
    assert.deepEqual(unhandled, []);
  });

  void it("routes remapped keys and encoded press/release/wheel input through TUI regions with offsets", async () => {
    const changes: string[] = [];
    let cancels = 0;
    const terminal = new VirtualTerminal(20, 12);
    const tui = new TUI(terminal);
    const header: Component = {
      render: () => ["settings", "────────"],
      invalidate: () => undefined,
    };
    const surface = new SyTuiSettingsSurface(
      options(
        [
          { id: "first", label: "First", currentValue: "off", values: ["off", "on"] },
          { id: "second", label: "Second", currentValue: "left", values: ["left", "right"] },
        ],
        {
          onChange: (id, value) => {
            changes.push(`${id}:${value}`);
          },
          onCancel: () => {
            cancels += 1;
          },
        },
      ),
    );
    setKeybindings(
      new KeybindingsManager(TUI_KEYBINDINGS, {
        "tui.select.down": "j",
        "tui.select.confirm": "x",
      }),
    );
    try {
      tui.addChild(header);
      tui.addChild(surface);
      tui.setFocus(surface);
      tui.start();
      await terminal.waitForRender();

      terminal.sendInput("j");
      terminal.sendInput("x");
      await terminal.waitForRender();
      // The first settings row is terminal row three after the two-row header.
      terminal.sendInput("\u001b[<64;1;3M");
      await terminal.waitForRender();
      terminal.sendInput("\u001b[<0;1;3M");
      terminal.sendInput("\u001b[<0;1;3m");
      terminal.sendInput("\u001b");

      assert.deepEqual(changes, ["second:right", "first:on"]);
      assert.equal(cancels, 1);
    } finally {
      tui.stop();
      setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS));
    }
  });
});
