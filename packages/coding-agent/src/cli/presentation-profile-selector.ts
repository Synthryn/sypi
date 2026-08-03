import { ProcessTerminal, TUI } from "@synthryn/sypi-tui";
import type { SettingsManager } from "../core/settings-manager.ts";
import {
  PresentationProfileController,
  PresentationProfileStore,
  type PresentationColorDepth,
  type PresentationPalette,
} from "../modes/interactive/theme/presentation-profile.ts";
import { PresentationProfileSelectorComponent } from "../modes/interactive/components/presentation-profile-selector.ts";
import { initTheme, stopThemeWatcher } from "../modes/interactive/theme/theme.ts";

const ACCESSIBLE_PALETTE: PresentationPalette = {
  focus: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  selection: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  success: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  warning: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  error: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  "diff-added": {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  "diff-removed": {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
};

function terminalDepth(environment: NodeJS.ProcessEnv): PresentationColorDepth {
  if (environment["COLORTERM"]?.toLowerCase().includes("truecolor")) return "truecolor";
  return environment["TERM"]?.includes("256color") ? "256color" : "16color";
}

export interface SelectPresentationProfileOptions {
  readonly cwd: string;
  readonly agentDir: string;
  readonly projectTrusted: boolean;
  readonly settingsManager: SettingsManager;
}

/** Launch profile settings with package TUI input/focus ownership. */
export async function selectPresentationProfile(
  options: SelectPresentationProfileOptions,
): Promise<void> {
  initTheme(options.settingsManager.getTheme(), true);
  const controller = new PresentationProfileController(
    new PresentationProfileStore({
      cwd: options.cwd,
      agentDir: options.agentDir,
      projectTrusted: options.projectTrusted,
    }),
    {
      colorDepth: terminalDepth(process.env),
      unicode: process.env["TERM"] !== "dumb",
      enhancedGlyphs: false,
      reducedMotion: options.settingsManager.getMotionLevel() !== "full",
    },
  );
  return new Promise((resolve) => {
    const ui = new TUI(new ProcessTerminal(), undefined, options.agentDir);
    const done = () => {
      controller.dispose();
      ui.stop();
      stopThemeWatcher();
      resolve();
    };
    const selector = new PresentationProfileSelectorComponent({
      controller,
      palette: ACCESSIBLE_PALETTE,
      onDone: done,
      onError: (error) => process.stderr.write(`presentation: ${error.message}\n`),
    });
    ui.addChild(selector);
    ui.setFocus(selector);
    ui.start();
  });
}
