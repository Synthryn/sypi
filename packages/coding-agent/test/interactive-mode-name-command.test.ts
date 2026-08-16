import type { Component, RenderContext, RenderedRegion, TUI } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type {
  OverlayComponent,
  OverlayFactory,
  OverlayHost,
  OverlayHostOptions,
} from "../src/core/tui/overlay.ts";
import {
  CommandHandlers,
  type CommandHandlersHost,
} from "../src/modes/interactive/command-handlers.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";

/** Mounts one overlay and hands the framed component back so a test can drive it. */
class RecordingOverlayHost {
  mounted: OverlayComponent | undefined;
  options: OverlayHostOptions | undefined;
  readonly ready: Promise<void>;
  private announce!: () => void;

  constructor() {
    this.ready = new Promise<void>((resolve) => {
      this.announce = resolve;
    });
  }

  custom<T>(factory: OverlayFactory<T>, options?: OverlayHostOptions): Promise<T> {
    return new Promise<T>((resolve) => {
      void (async () => {
        this.options = options;
        this.mounted = await factory(
          {} as TUI,
          theme,
          KeybindingsManager.create(),
          resolve as (value: T) => void,
        );
        this.announce();
      })();
    });
  }
}

type NameHostMocks = {
  ui: { requestRender: () => void };
  session: () => { setSessionName: (name: string) => void };
  sessionManager: () => { getSessionName: () => string | undefined };
  overlay: () => OverlayHost;
  chat: () => { addChild: (child: Component) => void };
  showStatus: (message: string) => void;
  showWarning: (message: string) => void;
};

function harness(currentName: string | undefined): {
  handlers: CommandHandlers;
  overlay: RecordingOverlayHost;
  named: string[];
  statuses: string[];
  rows: Component[];
} {
  initTheme("dark");
  const overlay = new RecordingOverlayHost();
  const named: string[] = [];
  const statuses: string[] = [];
  const rows: Component[] = [];
  let name = currentName;
  const host: NameHostMocks = {
    ui: { requestRender: vi.fn<() => void>() },
    session: () => ({
      setSessionName: (next: string) => {
        named.push(next);
        name = next;
      },
    }),
    sessionManager: () => ({ getSessionName: () => name }),
    overlay: () => overlay as unknown as OverlayHost,
    chat: () => ({ addChild: (child: Component) => rows.push(child) }),
    showStatus: (message: string) => statuses.push(message),
    showWarning: vi.fn<(message: string) => void>(),
  };
  return {
    handlers: new CommandHandlers(host as unknown as CommandHandlersHost),
    overlay,
    named,
    statuses,
    rows,
  };
}

function type(component: OverlayComponent, text: string): void {
  for (const character of text) component.handleInput?.(character);
}

function regionsInto(regions: RenderedRegion[]): RenderContext {
  return {
    publish: (region): void => {
      regions.push(region);
    },
    offset: (): RenderContext => regionsInto(regions),
  };
}

describe("CommandHandlers /name", () => {
  it("keeps the fast path for /name <value> without mounting a modal", async () => {
    const { handlers, overlay, named, statuses, rows } = harness(undefined);

    await handlers.handleNameCommand("/name shipping-lane");

    expect(named).toEqual(["shipping-lane"]);
    expect(overlay.mounted).toBeUndefined();
    expect(statuses).toEqual(["session name set: shipping-lane"]);
    expect(rows).toEqual([]);
  });

  it("opens a bordered prompt with an empty state and a legend for a bare /name", async () => {
    const { handlers, overlay } = harness(undefined);

    const done = handlers.handleNameCommand("/name");
    await overlay.ready;
    const component = overlay.mounted;
    expect(component).toBeDefined();
    const rendered = component?.render(60).join("\n") ?? "";

    expect(rendered).toContain("name this session");
    expect(rendered).toContain("this session has no name yet");
    expect(rendered).toContain("enter/click save · esc close");
    expect(rendered).toContain("╭");
    expect(rendered).toContain("╰");

    component?.handleInput?.("");
    await done;
  });

  it("keeps narrow prompt actions pointer-complete", async () => {
    const { handlers, named, overlay } = harness(undefined);

    const done = handlers.handleNameCommand("/name");
    await overlay.ready;
    const options = overlay.options?.overlayOptions;
    const overlayOptions = typeof options === "function" ? options() : options;
    expect(overlayOptions?.pointerPolicy).toBe("full");

    const component = overlay.mounted;
    expect(component).toBeDefined();
    if (component === undefined) throw new Error("name prompt did not mount");
    type(component, "narrow-name");
    const regions: RenderedRegion[] = [];
    component.render(20, regionsInto(regions));
    const submit = regions.find((region) => region.id === "session-name-submit");
    const cancel = regions.find((region) => region.id === "session-name-cancel");

    expect(submit).toBeDefined();
    expect(cancel).toBeDefined();
    expect(submit?.row).not.toBe(cancel?.row);
    submit?.handlePointer({ kind: "activate", column: 0, row: 0 });
    await done;

    expect(named).toEqual(["narrow-name"]);
  });

  it("submits a typed name and leaves the session untouched on cancel", async () => {
    const submit = harness(undefined);
    const submitted = submit.handlers.handleNameCommand("/name");
    await submit.overlay.ready;
    type(submit.overlay.mounted as OverlayComponent, "harbour");
    submit.overlay.mounted?.handleInput?.("\r");
    await submitted;
    expect(submit.named).toEqual(["harbour"]);

    const cancel = harness("harbour");
    const cancelled = cancel.handlers.handleNameCommand("/name");
    await cancel.overlay.ready;
    expect(cancel.overlay.mounted?.render(60).join("\n")).toContain("current name: harbour");
    cancel.overlay.mounted?.handleInput?.("");
    await cancelled;
    expect(cancel.named).toEqual([]);
    expect(cancel.statuses).toEqual(["session name unchanged: harbour"]);
  });
});
