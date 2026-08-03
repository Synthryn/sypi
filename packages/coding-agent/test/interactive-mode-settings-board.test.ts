import { describe, expect, it, vi } from "vitest";
import type { OverlayFactory, OverlayHostOptions } from "../src/core/tui/overlay.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type SettingsBoardMode = {
  showExtensionCustom<T>(
    factory: OverlayFactory<T>,
    options?: OverlayHostOptions & { readonly overlay?: boolean },
  ): Promise<T>;
  showWarning(message: string): void;
  showError(message: string): void;
};

const settingsBoardMethod = InteractiveMode.prototype as unknown as {
  showSettingsSelector(this: SettingsBoardMode): void;
};

describe("InteractiveMode /settings board", () => {
  it("mounts settings in a fullscreen shared workspace", () => {
    let options: (OverlayHostOptions & { readonly overlay?: boolean }) | undefined;
    const mode: SettingsBoardMode = {
      showExtensionCustom: <T>(
        _factory: OverlayFactory<T>,
        next?: OverlayHostOptions & { readonly overlay?: boolean },
      ): Promise<T> => {
        options = next;
        return new Promise<T>(() => {});
      },
      showWarning: vi.fn<(message: string) => void>(),
      showError: vi.fn<(message: string) => void>(),
    };

    settingsBoardMethod.showSettingsSelector.call(mode);

    expect(options?.overlay).toBe(true);
    const overlayOptions = options?.overlayOptions;
    expect(typeof overlayOptions).toBe("function");
    expect(typeof overlayOptions === "function" ? overlayOptions() : undefined).toMatchObject({
      anchor: "center",
      fullscreen: true,
      pointerPolicy: "full",
      width: expect.anything(),
      maxHeight: expect.anything(),
    });
  });
});
