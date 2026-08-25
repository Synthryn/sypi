import { beforeEach, describe, expect, it } from "vitest";
import { TUI } from "../../tui/src/tui.ts";
import { RecordingTerminal } from "../../tui/test/recording-terminal.ts";
import {
  StartupDiagnosticsInboxComponent,
  type StartupDiagnostic,
} from "../src/modes/interactive/components/startup-diagnostics-inbox.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const catalogDiagnostic: StartupDiagnostic = {
  id: "model-catalog",
  severity: "error",
  summary: "model catalog needs attention",
  detail: "provider credentials could not be resolved",
  action: { id: "settings/providers", label: "open provider settings" },
};

const rosterDiagnostic: StartupDiagnostic = {
  id: "tool-roster",
  severity: "warning",
  summary: "one local roster entry is unavailable",
  detail: "review installed tools before assigning that role",
  action: { id: "doctor", label: "run doctor" },
};

describe("startup diagnostics pointer safety", () => {
  beforeEach(() => {
    initTheme("dark");
  });

  it("cancels a held click when a replacement diagnostic takes its row", async () => {
    const opened: string[] = [];
    const inbox = new StartupDiagnosticsInboxComponent([catalogDiagnostic, rosterDiagnostic], {
      onAction: (diagnostic) => opened.push(diagnostic.action.id),
    });
    inbox.setExpanded(true);
    const terminal = new RecordingTerminal(80, 24);
    const tui = new TUI(terminal);
    tui.addChild(inbox);
    tui.start();
    await tui.waitForRenderForTest();

    try {
      terminal.sendInput("\u001b[<0;1;2M");
      inbox.setDiagnostics([rosterDiagnostic, catalogDiagnostic]);
      tui.requestRender();
      await tui.waitForRenderForTest();
      expect(inbox.render(80).join("\n")).toContain("> model catalog needs attention");
      terminal.sendInput("\u001b[<0;1;2m");

      expect(opened).toEqual([]);
    } finally {
      tui.stop();
    }
  });
});
