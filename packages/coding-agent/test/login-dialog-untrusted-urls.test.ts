import {
  type RenderContext,
  type RenderedRegion,
  setKeybindings,
  type TUI,
} from "@synthryn/sypi-tui";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { LoginDialogComponent } from "../src/modes/interactive/components/login-dialog.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

vi.mock("../src/utils/open-browser.ts", () => ({
  openBrowser: vi.fn<(target: string) => Promise<void>>().mockResolvedValue(undefined),
}));

/** An OSC sequence that retitles the window - harmless to demonstrate, not to run. */
const INJECTED = "\x1b]0;pwned\x07";

interface LoginDialogCapabilities {
  readonly copyText: ((text: string) => Promise<boolean>) | undefined;
  readonly openUrl: ((url: string) => Promise<void>) | undefined;
}

function createDialog(capabilities?: LoginDialogCapabilities): LoginDialogComponent {
  return new LoginDialogComponent(
    { requestRender: vi.fn<() => void>() } as unknown as TUI,
    "radius",
    () => {},
    "Radius",
    undefined,
    capabilities,
  );
}

/** The raw frame, escapes intact - stripping them here would hide the bug. */
function rawRender(dialog: LoginDialogComponent): string {
  return dialog.render(120).join("\n");
}

function plainRender(dialog: LoginDialogComponent): string {
  return stripAnsi(rawRender(dialog));
}

function authUrlRegion(dialog: LoginDialogComponent): RenderedRegion {
  const regions: RenderedRegion[] = [];
  const context: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => context,
  };
  dialog.render(120, context);
  const region = regions.find(({ id }) => id === "login-auth-url");
  if (region === undefined) throw new Error("expected login auth URL region");
  return region;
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

describe("LoginDialogComponent SSH URL actions", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
  });

  test("opens the sanitized authorization URL only when Enter is pressed", async () => {
    const openUrl = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
    const dialog = createDialog({
      copyText: vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true),
      openUrl,
    });

    dialog.showAuth(`https://radius.example/authorize${INJECTED}`);

    expect(openUrl).not.toHaveBeenCalled();
    expect(plainRender(dialog)).toContain(
      "remote or headless: copy this url into a browser you can reach",
    );

    dialog.handleInput("\n");

    await vi.waitFor(() => {
      expect(openUrl).toHaveBeenCalledWith("https://radius.example/authorize]0;pwned");
      expect(plainRender(dialog)).toContain("login: browser opened");
    });
  });

  test("uses a blank first Enter to open, then preserves manual callback entry", async () => {
    const openUrl = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
    const dialog = createDialog({
      copyText: vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true),
      openUrl,
    });
    dialog.showAuth("https://radius.example/authorize");
    const callback = dialog.showManualInput("paste callback url");

    expect(plainRender(dialog)).toContain("enter open url first; type or paste to submit");
    dialog.handleInput("\n");

    await vi.waitFor(() => {
      expect(openUrl).toHaveBeenCalledTimes(1);
      expect(plainRender(dialog)).toContain("enter submit");
    });

    const pasted = "http://localhost:1455/auth/callback?code=accepted";
    dialog.handleInput(pasted);
    dialog.handleInput("\n");

    await expect(callback).resolves.toBe(pasted);
    expect(openUrl).toHaveBeenCalledTimes(1);
  });

  test("submits a pasted callback without opening the browser first", async () => {
    const openUrl = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
    const dialog = createDialog({
      copyText: vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true),
      openUrl,
    });
    dialog.showAuth("https://radius.example/authorize");
    const callback = dialog.showManualInput("paste callback url");
    const pasted = "http://localhost:1455/auth/callback?code=accepted";

    dialog.handleInput(pasted);
    expect(plainRender(dialog)).not.toContain("enter open url first");
    expect(plainRender(dialog)).not.toContain("c copy");
    dialog.handleInput("\n");

    await expect(callback).resolves.toBe(pasted);
    expect(openUrl).not.toHaveBeenCalled();
  });

  test("copies the current device URL with c", async () => {
    const copyText = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true);
    const dialog = createDialog({
      copyText,
      openUrl: vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined),
    });
    dialog.showDeviceCode({
      userCode: "ABCD-1234",
      verificationUri: "https://radius.example/pair",
      intervalSeconds: 5,
      expiresInSeconds: 600,
    });

    dialog.handleInput("c");

    await vi.waitFor(() => {
      expect(copyText).toHaveBeenCalledWith("https://radius.example/pair");
      expect(plainRender(dialog)).toContain("login: url copied");
    });
  });

  test("highlights and copies the URL when it is dragged", async () => {
    const copyText = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true);
    const dialog = createDialog({
      copyText,
      openUrl: vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined),
    });
    dialog.showAuth("https://radius.example/authorize");
    const region = authUrlRegion(dialog);

    expect(region.clickOnly).toBe(true);
    expect(region.supportsDrag).toBe(true);
    expect(region.textSelectionSurface).toBe(true);
    region.handlePointer({ kind: "activate", column: 0, row: 0 });
    region.handlePointer({ kind: "drag", phase: "move", column: 8, row: 0 });
    expect(rawRender(dialog)).toContain("\x1b[7m");
    region.handlePointer({ kind: "drag", phase: "end", column: 8, row: 0 });

    await vi.waitFor(() => {
      expect(copyText).toHaveBeenCalledWith("https://radius.example/authorize");
      expect(plainRender(dialog)).toContain("login: url copied");
    });
  });

  test("falls back to terminal selection when clipboard copy fails", async () => {
    const copyText = vi
      .fn<(text: string) => Promise<boolean>>()
      .mockRejectedValue(new Error(`denied${INJECTED}`));
    const dialog = createDialog({
      copyText,
      openUrl: vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined),
    });
    dialog.showAuth("https://radius.example/authorize");

    dialog.handleInput("c");

    await vi.waitFor(() => {
      expect(plainRender(dialog)).toContain("shift+drag select");
      expect(plainRender(dialog)).toContain("clipboard unavailable: denied]0;pwned");
    });
    const output = rawRender(dialog);
    const region = authUrlRegion(dialog);
    expect(output).not.toContain(INJECTED);
    expect(region.supportsDrag).toBeUndefined();
    expect(region.textSelectionSurface).toBeUndefined();
  });

  test("keeps click-to-open when clipboard support is unavailable", async () => {
    const openUrl = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
    const dialog = createDialog({ copyText: undefined, openUrl });
    dialog.showAuth("https://radius.example/authorize");
    const callback = dialog.showManualInput("paste callback url");
    const region = authUrlRegion(dialog);

    expect(region.supportsDrag).toBeUndefined();
    expect(plainRender(dialog)).toContain("shift+drag select");
    expect(plainRender(dialog)).not.toContain("c copy");
    dialog.handleInput("c");
    dialog.handleInput("\n");
    await expect(callback).resolves.toBe("c");
    region.handlePointer({ kind: "activate", column: 0, row: 0 });

    await vi.waitFor(() => {
      expect(openUrl).toHaveBeenCalledWith("https://radius.example/authorize");
    });
  });
});
