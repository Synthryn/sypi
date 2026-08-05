import { describe, expect, it } from "vitest";
import type {
  ExtensionBoardOptions,
  ExtensionContext,
  ExtensionUIContext,
  SessionShutdownEvent,
  SessionStartEvent,
} from "../src/core/extensions/index.ts";
import type { StatuslineLiveHooks } from "../src/core/statusline-live-hooks.ts";
import { FooterSlot } from "../src/core/tui/footer-slot.ts";
import type { UsageSnapshotReader } from "../src/core/usage-snapshot.ts";
import { type Theme, theme } from "../src/modes/interactive/theme/theme.ts";
import { createHarness } from "./suite/harness.ts";

/** Every live hook the footer row does not depend on. */
const noOp = (): void => {};

const readUsageSnapshot: UsageSnapshotReader = async () => ({
  providers: [],
  warnAt: 75,
  criticalAt: 90,
  freshnessMs: 600_000,
});

/**
 * Stands in for the component mounted into the one footer row. The statusline
 * is the only claimant in this suite, so a mounted row is the statusline's.
 */
interface MountedFooter {
  readonly claimed: true;
  dispose?(): void;
}

function createUiContext(setFooter: ExtensionUIContext["setFooter"]): ExtensionUIContext {
  return {
    select: async () => undefined,
    confirm: async () => false,
    input: async () => undefined,
    notify: () => {},
    onTerminalInput: () => () => {},
    setStatus: () => {},
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setWidget: () => {},
    setFooter,
    setHeader: () => {},
    setTitle: () => {},
    custom: async <T>() => undefined as T,
    runBoard: async <T>(options: ExtensionBoardOptions<T>) => ({
      route: "headless" as const,
      value: await options.headless(),
    }),
    readUsageSnapshot,
    pasteToEditor: () => {},
    setEditorText: () => {},
    getEditorText: () => "",
    editor: async () => undefined,
    addAutocompleteProvider: () => {},
    setEditorComponent: () => {},
    getEditorComponent: () => undefined,
    get theme() {
      return theme;
    },
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: (_theme: string | Theme) => ({ success: false, error: "no ui in tests" }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {},
  };
}

/**
 * The core statusline reduced to what the footer row depends on: it claims the
 * row on session_start and stands down on session_shutdown.
 */
function createStatuslineDouble(events: string[]): StatuslineLiveHooks {
  return {
    sessionStart: (event: SessionStartEvent, context: ExtensionContext) => {
      events.push(`start:${event.reason}`);
      context.ui.setFooter(() => ({ render: () => ["statusline"], invalidate: () => {} }));
    },
    sessionShutdown: (event: SessionShutdownEvent) => {
      events.push(`shutdown:${event.reason}`);
    },
    agentStart: noOp,
    turnStart: noOp,
    messageStart: noOp,
    messageEnd: noOp,
    messageUpdate: noOp,
    toolExecutionStart: noOp,
    toolExecutionEnd: noOp,
    turnEnd: noOp,
    modelSelect: noOp,
    thinkingLevelSelect: noOp,
  };
}

describe("core statusline binding across a reload", () => {
  it("re-claims the footer row after reload replaces the extension runner", async () => {
    const events: string[] = [];
    const slot = new FooterSlot<MountedFooter>({
      addChild: () => {},
      removeChild: () => {},
      requestRender: () => {},
    });
    const harness = await createHarness();

    try {
      await harness.session.bindExtensions({
        uiContext: createUiContext((factory) => {
          slot.set(factory === undefined ? undefined : () => ({ claimed: true }));
        }),
        mode: "tui",
        coreStatuslineLiveHooks: createStatuslineDouble(events),
      });

      expect(events).toEqual(["start:startup"]);
      expect(slot.current).toBeDefined();

      // `/reload` empties the row and forgets its fallback before reloading, so
      // only a session_start on the replacement runner can bring it back.
      slot.reset();
      expect(slot.current).toBeUndefined();

      await harness.session.reload();

      expect(events).toEqual(["start:startup", "shutdown:reload", "start:reload"]);
      expect(slot.current).toBeDefined();
    } finally {
      harness.cleanup();
    }
  });
});
