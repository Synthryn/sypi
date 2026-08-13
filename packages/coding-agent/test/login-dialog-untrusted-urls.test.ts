import { setKeybindings, type TUI } from "@synthryn/sypi-tui";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { LoginDialogComponent } from "../src/modes/interactive/components/login-dialog.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

vi.mock("../src/utils/open-browser.ts", () => ({
  openBrowser: vi.fn<(target: string) => Promise<void>>().mockResolvedValue(undefined),
}));

/** An OSC sequence that retitles the window - harmless to demonstrate, not to run. */
const INJECTED = "\x1b]0;pwned\x07";

function createDialog(): LoginDialogComponent {
  return new LoginDialogComponent(
    { requestRender: vi.fn<() => void>() } as unknown as TUI,
    "radius",
    () => {},
    "Radius",
  );
}

/** The raw frame, escapes intact - stripping them here would hide the bug. */
function rawRender(dialog: LoginDialogComponent): string {
  return dialog.render(120).join("\n");
}

describe("LoginDialogComponent hyperlinks to server-named urls", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
  });

  // The url is spliced into an OSC-8 escape sequence, so a control character in
  // it would close that sequence early and the rest would be read as terminal
  // commands. It is the login gateway's text, which is nobody's promise.
  test("strips control characters from a device-code verification uri", () => {
    const dialog = createDialog();
    dialog.showDeviceCode({
      userCode: `ABCD-1234${INJECTED}`,
      verificationUri: `https://radius.example/pair${INJECTED}`,
      intervalSeconds: 5,
      expiresInSeconds: 600,
    });

    const output = rawRender(dialog);
    expect(output).not.toContain(INJECTED);
    expect(output).not.toContain("\x1b]0;");
    expect(output).toContain("https://radius.example/pair");
    // What is left of the injection is inert text: without its escape introducer
    // no terminal reads it as anything but characters.
    expect(output).toContain("enter code: ABCD-1234]0;pwned");
  });

  test("strips control characters from an authorization url", () => {
    const dialog = createDialog();
    dialog.showAuth(`https://radius.example/authorize${INJECTED}`);

    const output = rawRender(dialog);
    expect(output).not.toContain(INJECTED);
    expect(output).toContain("https://radius.example/authorize");
  });

  test("strips control characters from a provider information link", () => {
    const dialog = createDialog();
    dialog.showInfo("Configure credentials outside sypi.", [
      { label: `Docs${INJECTED}`, url: `https://radius.example/docs${INJECTED}` },
    ]);

    const output = rawRender(dialog);
    expect(output).not.toContain(INJECTED);
    expect(output).toContain("https://radius.example/docs");
  });
});
