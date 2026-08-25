import type { MotionLevel } from "../../../core/tui/index.ts";
import type { FirstRunModelSelection } from "../../../core/settings-manager.ts";
import type { FirstRunProviderRoute } from "../../../core/first-run-provider-route.ts";
import type { MotionSchedule } from "./first-time-setup-motion.ts";
import type { FirstRunExtension } from "./first-time-setup-search.ts";

export type FirstTimeSetupResult =
  | {
      readonly kind: "completed";
      readonly theme: string;
      readonly shareAnalytics: boolean;
      readonly modelSelection?: FirstRunModelSelection;
      readonly extensionSources?: readonly string[];
    }
  | { readonly kind: "skipped" };

export interface FirstTimeSetupOptions {
  readonly detectedTheme: string;
  readonly motionLevel?: MotionLevel;
  readonly now?: () => number;
  readonly schedule?: MotionSchedule;
  readonly isReady?: () => boolean;
  readonly readinessMessage?: () => string | undefined;
  readonly viewportRows?: () => number;
  readonly providerRoute?: FirstRunProviderRoute;
  readonly extensions?: readonly FirstRunExtension[];
  readonly copyText?: (text: string) => Promise<void>;
  readonly openUrl?: (url: string) => Promise<void>;
  readonly onThemePreview: (themeName: string) => void;
  readonly onRequestRender?: () => void;
  readonly onSubmit: (result: FirstTimeSetupResult) => void;
  readonly onCancel: () => void;
}
