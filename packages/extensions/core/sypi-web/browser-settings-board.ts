import type {
  Component,
  ExtensionCommandContext,
  ListDetail,
  ListDetailPane,
  SettingsRouteRegistration,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { CancelClaim, RenderContext, TuiInputLayer } from "@synthryn/sypi-tui";
import { normalizeBrowserRuntimeChain, type BrowserRuntimeId } from "./browser-catalog.ts";
import type { BrowserRuntimeManager, BrowserRuntimeStatus } from "./browser-install.ts";
import type { Fg } from "./browser-settings-support.ts";

export interface BrowserRuntimeBoardOptions {
  readonly ctx: ExtensionCommandContext;
  readonly foreground: Fg;
  readonly requestRender: () => void;
  readonly close: () => void;
  readonly runtimes: BrowserRuntimeManager;
  readonly crawl4aiInstalled: () => boolean;
}

export interface DirectSettingsHost {
  readonly foreground: Fg;
  requestRender(): void;
  close(): void;
}

export interface DirectSettingsRoute extends SettingsRouteRegistration {
  readonly content: (ctx: ExtensionCommandContext, host: DirectSettingsHost) => Component;
}

export type BrowserBoardAction = "primary" | "toggle" | "earlier" | "later" | "remove";

export interface BrowserBoardActionState {
  readonly enabledIndex: number;
  readonly enabledCount: number;
  readonly ready: boolean;
  readonly removable: boolean;
  readonly selectedEnabled: boolean;
  readonly state: BrowserRuntimeStatus["state"];
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

export function browserFallbacksFromSettings(value: unknown): readonly BrowserRuntimeId[] {
  return normalizeBrowserRuntimeChain(asRecord(value)?.["browserFallbacks"]);
}

export function browserFallbackSummary(chain: readonly BrowserRuntimeId[]): string {
  if (chain.length === 0) return "plain HTTP only";
  return `${chain.length} enabled`;
}

export function createInputLayer(onKey: (data: string) => void): TuiInputLayer {
  return {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") onKey(event.data);
    },
  };
}

export class BrowserRuntimeSurface implements Component {
  private current: ListDetail<BrowserRuntimeId>;
  private disposed = false;

  constructor(current: ListDetail<BrowserRuntimeId>) {
    this.current = current;
  }

  get inputLayer(): TuiInputLayer {
    return this.current.inputLayer;
  }

  get cancelClaim(): CancelClaim {
    return this.current.cancelClaim;
  }

  get pointerPolicy() {
    return this.current.pointerPolicy;
  }

  get activePane(): ListDetailPane {
    return this.current.activePane;
  }

  replace(next: ListDetail<BrowserRuntimeId>): void {
    if (this.disposed) {
      next.dispose();
      return;
    }
    const previous = this.current;
    this.current = next;
    previous.dispose();
  }

  setActivePane(pane: ListDetailPane): boolean {
    return this.current.setActivePane(pane);
  }

  handleInput(data: string): void {
    this.current.handleInput(data);
  }

  render(width: number, context?: RenderContext): string[] {
    return this.current.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.current.renderViewport(width, rows, context);
  }

  invalidate(): void {
    this.current.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.current.dispose();
  }
}
